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
  const lines = issue.props[RUN_PROP] as RunLine[];
  assert.equal(lines.length, 5);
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
  assert.equal((issue.props[REQUEST_PROP] as { formToken: string }).formToken, 'tok-1');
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
  await store.putFormSubmission('tok-2', { by: 'real-clerk' });
  const key = await jira.createIssue({ project: await jira.findProject(), summary: 'x', description: [], properties: [{ key: REQUEST_PROP, value: { id: 'REQ-1', receivedAt: NOW, ...luma, formToken: 'tok-2' } }] });
  await onIssueCreatedFor(store, jira, key, 'the-app', NOW);
  assert.equal((await store.getVendor('V-LUMA'))?.pending?.verification.requestedBy, 'real-clerk');
});

test('a form token copied onto another issue is ignored: the requester is that issue\'s creator', async () => {
  const { store, jira } = await demoSite();
  const r = await reportChange(store, jira, luma, 'real-clerk', NOW, 'tok-3');
  assert.ok(r.ok);
  // Someone with edit rights copies the request, with its token, onto their own issue for Bluewave.
  const key = await jira.createIssue({ project: await jira.findProject(), summary: 'copy', description: [], properties: [{ key: REQUEST_PROP, value: { id: 'REQ-X', receivedAt: NOW, ...luma, vendorId: 'V-BLUE', senderEmail: 'ar@bluewave.example', formToken: 'tok-3' } }] });
  await onIssueCreatedFor(store, jira, key, 'mallory', NOW);
  assert.equal((await store.getVendor('V-BLUE'))?.pending?.verification.requestedBy, 'mallory');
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
