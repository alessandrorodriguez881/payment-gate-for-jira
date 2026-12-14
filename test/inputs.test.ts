// The page's own inputs (20-nov): the "Report a bank-detail change" form and the payment file
// (CSV or SEPA pain.001) checked before it goes to the bank and turned into a payment-run issue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import {
  issueView, onIssueCreatedFor, reportChange, runFromFile, samplePaymentFile, setupSite, supplierChoices, REQUEST_PROP, RUN_PROP,
} from '../src/forge/site.ts';
import { checkPaymentFile, importSuppliers, recordStep, validateRun, NO_SUPPLIER } from '../src/forge/handlers.ts';
import { DEMO_HISTORY, validateIssue } from '../src/forge/site.ts';
import { decodeUpload, parseAmount, parsePaymentFile } from '../src/core/payment-file.ts';
import { makeIban } from '../src/core/iban.ts';
import { VENDORS } from '../src/core/demo-data.ts';
import type { RunLine } from '../src/core/gate.ts';

const NOW = '2026-12-07T09:00:00Z';

class FakeJira implements JiraPort {
  issues = new Map<string, { summary: string; description: string[]; props: Record<string, unknown> }>();
  async findProject(): Promise<ProjectRef> { return { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' }; }
  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[] }) {
    const key = `${input.project.key}-${this.issues.size + 1}`;
    this.issues.set(key, { summary: input.summary, description: input.description, props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])) });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) { this.issues.get(k)!.props[prop] = structuredClone(value); }
  async isAdmin(_accountId: string) { return true; }
}

async function demoSite() {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await setupSite(store, jira, NOW);
  assert.ok(r.ok);
  for (const k of r.created) await onIssueCreatedFor(store, jira, k, 'app-user', NOW);
  return { store, jira };
}

const v = (id: string) => VENDORS.find((x) => x.id === id)!;
const luma = { vendorId: 'V-LUMA', newIban: makeIban('IT', 'X' + '99999' + '04100' + '000000000041'), senderEmail: 'amministrazione@lumaprint.example', message: 'New account for the next payments. Letter attached.' };

// ── Amounts ─────────────────────────────────────────────────────────────────────────────────────
test('amounts: dot or comma decimals and thousands are read; ambiguous, negative or odd ones are refused', () => {
  for (const [raw, n] of [['48250', 48250], ['48250.00', 48250], ['48250,5', 48250.5], ['48,250.00', 48250], ['48.250,00', 48250], ['1.234.567,89', 1234567.89], ['1,234,567', 1234567], ['EUR 99.90', 99.9], ['12 900,00', 12900]] as const) {
    assert.equal(parseAmount(raw), n, raw);
  }
  for (const raw of ['1.250', '1,250', '-100', '0', '0.00', '12.345.67', '1,23,456', 'ten', '', '100.123', '1.234,56.7']) {
    assert.equal(parseAmount(raw), undefined, raw);
  }
});

// ── Payment file ────────────────────────────────────────────────────────────────────────────────
test('the sample SEPA file: verified accounts PAY, a held supplier and the fraudster\'s new account HOLD, an account no supplier has BLOCK', async () => {
  const { store } = await demoSite();
  const r = await checkPaymentFile(store, samplePaymentFile('pain.001'), 'treasurer-1');
  assert.equal(r.format, 'pain.001');
  assert.deepEqual(r.rejected, []);
  assert.deepEqual(r.rows.map((x) => [x.vendorId, x.decision]), [['V-BLUE', 'PAY'], ['V-LUMA', 'PAY'], ['V-NORD', 'HOLD'], ['V-ACME', 'HOLD'], ['', 'BLOCK']]);
  assert.match(r.rows[3].reason, /new account from a bank-detail change that is not verified/);
  assert.equal(r.rows[4].reason, NO_SUPPLIER);
  assert.match(r.rows[4].supplier, /Orbis Facility Services \(name in the file\)/);
  assert.equal(r.ok, false);
  assert.deepEqual(r.summary, { PAY: 2, HOLD: 2, BLOCK: 1, ESCALATE: 0 });
  assert.ok(r.rows.every((x) => !/\d{6,}/.test(x.account.replace(/\s/g, '').slice(4, -4))), 'accounts come back masked');
});

test('the sample CSV gives the same answers as the SEPA file', async () => {
  const { store } = await demoSite();
  const a = await checkPaymentFile(store, samplePaymentFile('pain.001'), 't');
  const b = await checkPaymentFile(store, samplePaymentFile('csv'), 't');
  assert.equal(b.format, 'csv');
  assert.deepEqual(b.rows.map((x) => [x.vendorId, x.decision, x.amount, x.currency]), a.rows.map((x) => [x.vendorId, x.decision, x.amount, x.currency]));
});

test('a CSV with supplier ids: the IBAN must be that supplier\'s verified account; a rejected fraud account is BLOCK §4.2', async () => {
  const { store } = await demoSite();
  // The judge rejects Acme's change: the call-back to the number on file says "we never asked".
  await recordStep(store, 'V-ACME', { kind: 'callback', phoneUsed: v('V-ACME').phoneOnFile, confirmed: false }, 'treasurer-1', NOW);
  const fraud = (await store.getVendor('V-ACME'))!.rejectedIbans[0];
  const csv = [
    'Lieferant;IBAN;Betrag;Währung',
    `V-BLUE;${v('V-LUMA').verifiedIban};1.200,00;EUR`,
    `V-ACME;${fraud};48.250,00;EUR`,
    `;${fraud};100,00;EUR`,
  ].join('\n');
  const r = await checkPaymentFile(store, csv, 't');
  assert.deepEqual(r.rows.map((x) => x.decision), ['BLOCK', 'BLOCK', 'BLOCK']);
  assert.match(r.rows[0].reason, /not the verified account on file/);
  assert.match(r.rows[1].reason, /rejected as suspected fraud/);
  assert.equal(r.rows[2].vendorId, 'V-ACME', 'a rejected account is still matched to its supplier');
});

test('unreadable lines are listed, and a file with any of them is never turned into a payment run', async () => {
  const { store, jira } = await demoSite();
  const csv = ['iban;amount', `${v('V-BLUE').verifiedIban};1.250`, `${v('V-LUMA').verifiedIban};-5`, ';100', `${v('V-LUMA').verifiedIban};300`].join('\n');
  const r = await checkPaymentFile(store, csv, 't');
  assert.deepEqual(r.rejected.map((x) => x.line), [2, 3, 4]);
  assert.equal(r.rows.length, 1);
  assert.equal(r.ok, false);
  const before = jira.issues.size;
  const run = await runFromFile(store, jira, csv, 't', NOW);
  assert.equal(run.ok, false);
  assert.match((run as { message: string }).message, /Fix the file first: line 2/);
  assert.equal(jira.issues.size, before);
  assert.match(parsePaymentFile('supplier;amount\nV-1;10').rejected[0].reason, /Missing column\(s\): iban/);
  assert.match(parsePaymentFile('<Document><CstmrCdtTrfInitn/></Document>').rejected[0].reason, /No credit transfer/);
});

test('"Create the payment run": the file becomes a payment-run issue; the panel and the validator see every line, including the unknown account', async () => {
  const { store, jira } = await demoSite();
  const run = await runFromFile(store, jira, samplePaymentFile('pain.001'), 'treasurer-1', NOW);
  assert.ok(run.ok);
  const issue = jira.issues.get(run.issueKey)!;
  assert.match(issue.summary, /Payment run from a SEPA pain\.001 file \(2026-12-07\): 5 payments/);
  assert.match(issue.description[0], /2 PAY, 2 HOLD, 1 BLOCK/);
  const marker = issue.props[RUN_PROP] as { ref: string; payments: number };
  assert.equal(marker.payments, 5);
  const rec = await store.getIssueRecord(marker.ref);
  assert.ok(rec?.kind === 'run');
  const lines: RunLine[] = rec.kind === 'run' ? rec.lines : [];
  assert.equal(lines.length, 5);
  assert.ok(lines.every((l) => !JSON.stringify(issue).includes(l.iban)), 'no full account in the Jira issue');
  const view = await issueView(store, jira, run.issueKey, 'treasurer-1');
  assert.equal(view.kind, 'run');
  if (view.kind !== 'run') return;
  assert.equal(view.ok, false);
  assert.deepEqual(view.rows.map((x) => x.decision), ['PAY', 'PAY', 'HOLD', 'HOLD', 'BLOCK']);
  assert.equal(view.rows[4].reason, NO_SUPPLIER);
  assert.ok(view.rows.every((x) => x.currency === 'EUR'));
  const val = await validateRun(store, lines, 'treasurer-1');
  assert.equal(val.result, false);
  assert.match((val as { errorMessage: string }).errorMessage, /No supplier on file has this account/);
  // Only the payable lines: the run can be released.
  const ok = await validateRun(store, lines.slice(0, 2), 'treasurer-1');
  assert.deepEqual(ok, { result: true });
});

test('a file chosen in the file picker arrives as a data URL or base64 and is read as text', () => {
  const csv = 'iban;amount\nDE00;10';
  assert.equal(decodeUpload(`data:text/csv;base64,${Buffer.from(csv).toString('base64')}`), csv);
  assert.equal(decodeUpload(Buffer.from(csv).toString('base64')), csv);
  assert.equal(decodeUpload(csv), csv, 'pasted text is kept as it is');
  assert.equal(decodeUpload('ABCDEFGHIJKLMNOP\nQRST'), 'ABCDEFGHIJKLMNOP\nQRST', 'text with line breaks is never decoded');
});

// ── "Report a bank-detail change" form ──────────────────────────────────────────────────────────
test('the form creates the Jira issue and puts the supplier on hold at once; the person who sent it is the requester', async () => {
  const { store, jira } = await demoSite();
  const r = await reportChange(store, jira, luma, 'real-clerk', NOW, 'tok-1');
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.state, 'ON_HOLD');
  const issue = jira.issues.get(r.issueKey)!;
  assert.match(issue.summary, /Bank-detail change: Luma Print/);
  assert.ok(!issue.description.join(' ').includes(luma.newIban), 'the full IBAN never appears in the issue text');
  assert.equal((issue.props[REQUEST_PROP] as { ref: string }).ref, 'tok-1');
  assert.ok(!JSON.stringify(issue.props).includes(luma.newIban), 'the full IBAN is not in the issue data either');
  const rec = await store.getVendor('V-LUMA');
  assert.equal(rec?.pending?.issueKey, r.issueKey);
  assert.equal(rec?.pending?.verification.requestedBy, 'real-clerk');
  // Then Jira's "created" event arrives (the app created the issue): nothing changes, same requester.
  await onIssueCreatedFor(store, jira, r.issueKey, 'the-app', NOW);
  assert.equal((await store.getVendor('V-LUMA'))?.pending?.verification.requestedBy, 'real-clerk');
  // The supplier now shows its open change in the form's list.
  assert.equal((await supplierChoices(store)).find((s) => s.id === 'V-LUMA')?.openChange, r.issueKey);
});

test('if Jira\'s event arrives before the form finishes, the trigger still names the person, not the app', async () => {
  const store = new MemoryStore();
  const jira = new FakeJira();
  await setupSite(store, jira, NOW);
  // The app wrote its record, Jira created the issue, and the event came before the app linked the two.
  await store.putIssueRecord('tok-2', { kind: 'request', request: { id: 'REQ-1', receivedAt: NOW, ...luma }, by: 'real-clerk' });
  const key = await jira.createIssue({ project: await jira.findProject(), summary: 'x', description: [], properties: [{ key: REQUEST_PROP, value: { ref: 'tok-2', vendorId: 'V-LUMA', newAccount: 'masked' } }] });
  await onIssueCreatedFor(store, jira, key, 'the-app', NOW);
  assert.equal((await store.getVendor('V-LUMA'))?.pending?.verification.requestedBy, 'real-clerk');
  assert.equal((await store.getIssueRecord('tok-2'))?.issueKey, key, 'the trigger claims the record for its issue');
  assert.equal(await store.getIssueRef(key), 'tok-2');
});

test('a reference copied onto another issue is refused; a full request typed into an issue names its creator', async () => {
  const { store, jira } = await demoSite();
  const r = await reportChange(store, jira, luma, 'real-clerk', NOW, 'tok-3');
  assert.ok(r.ok);
  if (!r.ok) return;
  // Someone with edit rights copies the request's data, with its reference, onto their own issue.
  const copy = await jira.createIssue({ project: await jira.findProject(), summary: 'copy', description: [], properties: [{ key: REQUEST_PROP, value: jira.issues.get(r.issueKey)!.props[REQUEST_PROP] }] });
  const t = await onIssueCreatedFor(store, jira, copy, 'mallory', NOW);
  assert.equal(t.ok, false);
  assert.match((t as { message: string }).message, new RegExp(`payment-gate data of ${r.issueKey} \\(a copy`));
  assert.equal((await issueView(store, jira, copy, 'treasurer-1')).kind, 'none');
  // Writing a full request by hand (through the REST API) works as an integration would: the requester is the creator.
  const key = await jira.createIssue({ project: await jira.findProject(), summary: 'by hand', description: [], properties: [{ key: REQUEST_PROP, value: { id: 'REQ-X', receivedAt: NOW, ...luma, vendorId: 'V-BLUE', senderEmail: 'ar@bluewave.example', formToken: 'tok-3' } }] });
  await onIssueCreatedFor(store, jira, key, 'mallory', NOW);
  assert.equal((await store.getVendor('V-BLUE'))?.pending?.verification.requestedBy, 'mallory');
});

// ── S1 (23-nov): the full accounts live only in app storage ─────────────────────────────────────
test('S1: "Set up demo", the form and a payment file never put a full IBAN in a Jira issue', async () => {
  const { store, jira } = await demoSite();
  await reportChange(store, jira, luma, 'real-clerk', NOW);
  await runFromFile(store, jira, samplePaymentFile('pain.001'), 'treasurer-1', NOW);
  await runFromFile(store, jira, samplePaymentFile('csv'), 'treasurer-1', NOW);
  const ibans = new Set<string>();
  for (const r of await store.listVendors()) { ibans.add(r.vendor.verifiedIban); if (r.pending) ibans.add(r.pending.request.newIban); }
  for (const rec of store.records.values()) if (rec.kind === 'run') for (const l of rec.lines) ibans.add(l.iban);
  assert.ok(ibans.size >= 8);
  assert.equal(jira.issues.size, 7 + DEMO_HISTORY.length);   // + the work history (11-dec): no account in it
  for (const [key, issue] of jira.issues) for (const iban of ibans) assert.ok(!JSON.stringify(issue).includes(iban), `${key} shows ${iban}`);
});

test('S1: editing or deleting a run\'s data in Jira changes nothing: the validator checks the lines the app kept', async () => {
  const { store, jira } = await demoSite();
  const run = await runFromFile(store, jira, samplePaymentFile('csv'), 'treasurer-1', NOW);
  assert.ok(run.ok);
  if (!run.ok) return;
  const before = await validateIssue(store, jira, run.issueKey, 'treasurer-1');
  assert.equal(before.result, false);
  // Mallory swaps the lines for two payable ones (the old shape), then deletes the data altogether.
  const payable = [{ vendorId: 'V-BLUE', iban: v('V-BLUE').verifiedIban, amount: 10 }];
  await jira.setProperty(run.issueKey, RUN_PROP, payable);
  assert.deepEqual(await validateIssue(store, jira, run.issueKey, 'treasurer-1'), before);
  delete jira.issues.get(run.issueKey)!.props[RUN_PROP];
  assert.deepEqual(await validateIssue(store, jira, run.issueKey, 'treasurer-1'), before);
  const view = await issueView(store, jira, run.issueKey, 'treasurer-1');
  assert.ok(view.kind === 'run' && view.rows.length === 5);
});

test('S1: a run made before 23-nov, or a copy of another run, is not released; an issue with no gate data is', async () => {
  const { store, jira } = await demoSite();
  const project = await jira.findProject();
  const payable = [{ vendorId: 'V-BLUE', iban: v('V-BLUE').verifiedIban, amount: 10 }];
  // Before 23-nov the lines were in the issue. If such an issue exists, the gate does not trust them.
  jira.issues.set('PAY-90', { summary: 'old run', description: [], props: { [RUN_PROP]: payable } });
  const old = await validateIssue(store, jira, 'PAY-90', 'treasurer-1');
  assert.equal(old.result, false);
  assert.match(String((old as { errorMessage: string }).errorMessage), /made before 23-nov/);
  const oldView = await issueView(store, jira, 'PAY-90', 'treasurer-1');
  assert.ok(oldView.kind === 'run' && !oldView.ok && /create it again/.test(oldView.note ?? ''));
  // A clone of a real run carries its reference: refused on the clone.
  const run = await runFromFile(store, jira, samplePaymentFile('csv'), 'treasurer-1', NOW);
  assert.ok(run.ok);
  if (!run.ok) return;
  const clone = await jira.createIssue({ project, summary: 'clone', description: [], properties: [{ key: RUN_PROP, value: jira.issues.get(run.issueKey)!.props[RUN_PROP] }] });
  const c = await validateIssue(store, jira, clone, 'treasurer-1');
  assert.equal(c.result, false);
  assert.match(String((c as { errorMessage: string }).errorMessage), new RegExp(`data of ${run.issueKey}`));
  // Any other issue moves to Done as before.
  const plain = await jira.createIssue({ project, summary: 'a task', description: [], properties: [] });
  assert.deepEqual(await validateIssue(store, jira, plain, 'treasurer-1'), { result: true });
  // A run written in full by an integration when it creates the issue is kept and masked by the trigger.
  const ext = await jira.createIssue({ project, summary: 'from the ERP', description: [], properties: [{ key: RUN_PROP, value: payable }] });
  await onIssueCreatedFor(store, jira, ext, 'erp-user', NOW);
  assert.ok(!JSON.stringify(jira.issues.get(ext)!.props).includes(v('V-BLUE').verifiedIban));
  assert.deepEqual(await validateIssue(store, jira, ext, 'treasurer-1'), { result: true });
});

test('S1: "Set up demo" on a site with issues made before 23-nov masks them and keeps working', async () => {
  const store = new MemoryStore();
  const jira = new FakeJira();
  await setupSite(store, jira, NOW);
  // Put the old shape back, as the issues on the dev site still had it: the full request and the full lines.
  const map = await store.getDemoIssues();
  store.refs.clear();
  store.records.clear();
  const acmeReq = (await store.getVendor('V-ACME'))!.pending!.request;
  await jira.setProperty(map['CR-1'], REQUEST_PROP, { ...acmeReq, loggedBy: 'demo-ap-clerk' });
  await jira.setProperty(map.RUN, RUN_PROP, [{ vendorId: 'V-BLUE', iban: v('V-BLUE').verifiedIban, amount: 12_900 }]);
  const again = await setupSite(store, jira, NOW);
  assert.ok(again.ok && again.created.length === 0);
  assert.ok(!JSON.stringify(jira.issues.get(map['CR-1'])!.props).includes(acmeReq.newIban));
  assert.ok(!JSON.stringify(jira.issues.get(map.RUN)!.props).includes(v('V-BLUE').verifiedIban));
  const view = await issueView(store, jira, map.RUN, 'treasurer-1');
  assert.ok(view.kind === 'run' && view.rows.length === 5 && !view.note, 'the demo run is the app\'s own again, with its 5 lines');
});

test('the form says what is wrong and creates nothing: no supplier, bad email, empty text, or a change already open', async () => {
  const { store, jira } = await demoSite();
  const before = jira.issues.size;
  const cases: [Record<string, string>, RegExp][] = [
    [{ ...luma, vendorId: 'V-NOPE' }, /Pick a supplier/],
    [{ ...luma, newIban: 'hello' }, /Write the new IBAN/],
    [{ ...luma, senderEmail: 'not-an-email' }, /email address/],
    [{ ...luma, message: '   ' }, /Paste the text/],
    [{ ...luma, vendorId: 'V-ACME' }, /already has an open bank-detail change \(PAY-\d+\)/],
  ];
  for (const [form, msg] of cases) {
    const r = await reportChange(store, jira, form as never, 'real-clerk', NOW);
    assert.equal(r.ok, false);
    assert.match((r as { message: string }).message, msg);
  }
  assert.equal(jira.issues.size, before);
});

test('on a supplier imported from the ERP, the form\'s requester cannot verify their own request', async () => {
  const { store, jira } = await demoSite();
  const iban = makeIban('ES', '99990005550000000055');
  await importSuppliers(store, `id;name;country;email;iban;phone\nS-100;Real Supplier S.L.;ES;ap@real.example;${iban};+34 910 000 555`, 'erp', NOW);
  const r = await reportChange(store, jira, { vendorId: 'S-100', newIban: makeIban('LT', '9999900000000777'), senderEmail: 'ap@rea1.example', message: 'Urgent: new bank today.' }, 'real-clerk', NOW);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.risk, 'elevated');
  // The same person tries to approve: separation of duties says no.
  await recordStep(store, 'S-100', { kind: 'callback', phoneUsed: '+34 910 000 555', confirmed: true }, 'treasurer-1', NOW);
  const s = await recordStep(store, 'S-100', { kind: 'approve' }, 'real-clerk', NOW);
  assert.ok(s.ok);
  assert.equal(s.ok && s.status.state, 'ON_HOLD');
  assert.ok(s.ok && s.status.state === 'ON_HOLD' && s.status.violations.some((x) => /cannot be the requester/.test(x)));
});

test('the judges\' route in the README, step 9: these exact values put Luma on hold with 5 signs and 3 missing steps', async () => {
  const { store, jira } = await demoSite();
  const form = {
    vendorId: 'V-LUMA', newIban: 'GB82 WEST 1234 5698 7654 32', senderEmail: 'accounts@lumaprint-billing.example',
    message: 'Urgent: after an audit our bank account changed. Please pay the open invoice to the new account today.',
    phoneInRequest: '+44 7700 900123', vopResult: 'no_match',
  };
  const r = await reportChange(store, jira, form as never, 'judge', NOW);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.supplier, 'Luma Print S.r.l. (demo)');
  assert.equal(r.risk, 'elevated');
  assert.equal(r.state, 'ON_HOLD');
  assert.equal(r.signals.length, 5);
  assert.equal(r.missing.length, 3);
  // Step 6 before it: the sample SEPA file is 2 PAY, 2 HOLD, 1 BLOCK.
  const { store: s2 } = await demoSite();
  assert.deepEqual((await checkPaymentFile(s2, samplePaymentFile('pain.001'), 'judge')).summary, { PAY: 2, HOLD: 2, BLOCK: 1, ESCALATE: 0 });
});

test('a judge\'s own export is read whatever its columns are called: units in brackets, "in EUR", payee or beneficiary columns (6-dec)', async () => {
  const { store } = await demoSite();
  const blue = v('V-BLUE').verifiedIban;
  const luma = v('V-LUMA').verifiedIban;
  const exports: [string, string][] = [
    ['a bank portal in English', 'Beneficiary;Beneficiary IBAN;Amount (EUR);Currency'],
    ['an ERP in English', 'Payee name;Payee IBAN;Payment amount;Ccy'],
    ['SAP', 'Name 1;IBAN;Amount in LC;Crcy'],
    ['a German bank', 'Empfänger;IBAN;Betrag in EUR;Währung'],
    ['a Spanish bank', 'Beneficiario;Cuenta destino;Importe (€);Divisa'],
  ];
  for (const [who, header] of exports) {
    const file = [header, `Bluewave Cloud Ltd;${blue};12900.00;EUR`, `Luma Print S.r.l.;${luma};3150.00;EUR`].join('\n');
    const check = await checkPaymentFile(store, file, 'judge');
    assert.deepEqual(check.rejected, [], who);
    assert.deepEqual(check.rows.map((x) => [x.vendorId, x.decision, x.currency]), [['V-BLUE', 'PAY', 'EUR'], ['V-LUMA', 'PAY', 'EUR']], who);
  }
  // A judge's own supplier list, with the same kind of headers.
  const kite = makeIban('NL', 'DEMO' + '0000000707');
  const imported = await importSuppliers(store, [
    'Supplier code;Company name;Country;E-mail address;IBAN (verified);Phone number',
    `V-OWN;Own Test Supplier B.V.;NL;ap@owntest.example;${kite};+31 20 000 0707`,
  ].join('\n'), 'judge', NOW);
  assert.deepEqual(imported.rejected, []);
  assert.equal(imported.created.length, 1);
});

test('the form: an account pasted in the message reaches Jira masked, like the account line next to it', async () => {
  const { store, jira } = await demoSite();
  const grouped = luma.newIban.replace(/(.{4})/g, '$1 ').trim();
  const r = await reportChange(store, jira, { ...luma, message: `Please pay to ${grouped} from today.` }, 'real-clerk', NOW, 'tok-mask');
  assert.ok(r.ok);
  if (!r.ok) return;
  const text = jira.issues.get(r.issueKey)!.description.join(' ');
  assert.ok(!text.replace(/\s/g, '').includes(luma.newIban), 'the full IBAN never appears in the issue text, also when the person pasted it');
  assert.match(text, /Message: "Please pay to IT/);
});
