// The bank's export of the payments already sent, checked when it reaches Jira (11-dec; jury: "the app
// only advises; the ERP and the bank pay without asking it"). An email rule or a clerk forwards it each
// morning as an ordinary issue whose summary names it. The trigger checks it exactly like "Check a payment
// file" and leaves, on that issue only, one comment with masked accounts and a searchable state. A flagged
// line is a payment the gate does not answer PAY for. Nothing is held, released or undone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import type { Note } from '../src/forge/issue-notes.ts';
import { EXPORT_PROP, STATUS_PROP, SUGGEST_PROP } from '../src/forge/issue-notes.ts';
import { BANK_EXPORT, TRY_IT_TICKET, appIssue, bankExportIn, issueView, onIssueCreatedFor, sampleBankExport, samplePaymentFile, setupSite } from '../src/forge/site.ts';
import { checkPaymentFile, namedOtherwise, NO_SUPPLIER } from '../src/forge/handlers.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';
import { makeIban, maskAccountsIn, maskIban, normalizeIban } from '../src/core/iban.ts';
import { ibansIn } from '../src/core/request-draft.ts';

const NOW = '2026-12-11T07:00:00Z';
const LATER = '2026-12-11T07:00:05Z';
const JUDGE = '712020:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const v = (id: string) => VENDORS.find((x) => x.id === id)!;
const ACME_FRAUD = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req.newIban;

type Made = { text: string; props: Record<string, unknown>; comments: Note[] };

class FakeJira implements JiraPort {
  issues = new Map<string, Made>();
  project: ProjectRef = { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' };
  failComments = false;   // Jira refuses the app's comments
  failProps = false;      // Jira refuses to write issue properties
  failText = false;       // Jira refuses to give the issue's text
  writes = 0;             // properties and comments written
  textReads = 0;
  async findProject() { return this.project; }
  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[]; assignee?: string }) {
    const key = `${input.project.key}-${this.issues.size + 1}`;
    this.issues.set(key, { text: `${input.summary}\n${input.description.join('\n')}`, props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])), comments: [] });
    return key;
  }
  /** An ordinary issue made by a person or an email rule: a summary, a description, no app data. */
  ticket(summary: string, description: string) {
    const key = `OPS-${this.issues.size + 1}`;
    this.issues.set(key, { text: `${summary}\n${description}`, props: {}, comments: [] });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) {
    if (this.failProps) throw new Error('Jira property write failed (403)');
    this.writes++;
    this.issues.get(k)!.props[prop] = structuredClone(value);
  }
  async isAdmin() { return true; }
  async addComment(k: string, note: Note) {
    if (this.failComments) throw new Error('Jira comment failed (403)');
    this.writes++;
    this.issues.get(k)!.comments.push(structuredClone(note));
  }
  async getIssueText(k: string) {
    this.textReads++;
    if (this.failText) throw new Error('Jira read failed (500)');
    return this.issues.get(k)?.text;
  }
}

const plain = (n: Note) => n.map((p) => p.map((x) => (typeof x === 'string' ? x : '@')).join('')).join('\n');
const comments = (jira: FakeJira, k: string) => jira.issues.get(k)!.comments.map(plain);
const message = (r: unknown) => (r as { message: string }).message;

/** "Set up demo", then the trigger for every issue it created, as on a real site: Acme, Orbis and Nordlicht on hold. */
async function demoSite() {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await setupSite(store, jira, NOW, undefined, JUDGE);
  if (!r.ok) throw new Error('setup failed');
  for (const k of r.created) await onIssueCreatedFor(store, jira, k, 'app-user', NOW);
  return { store, jira };
}

/** The valid IBANs in a text, also between the separators of a CSV (ibansIn splits on spaces only). */
const accountsIn = (text: string) => ibansIn(text.replace(/[;,]/g, ' '));

/** No account in a comment: no valid IBAN in it (with or without spaces), and not the middle of any of these. */
function assertMasked(text: string, accounts: string[]) {
  assert.ok(accounts.length > 0);
  assert.deepEqual(accountsIn(text), [], text);
  const flat = text.replace(/[\s.-]/g, '');
  for (const a of accounts) assert.ok(!flat.includes(normalizeIban(a).slice(4, -4)), `${a} in: ${text}`);
}

// As a Spanish bank exports it (test/real-cases.test.ts): its own columns, Spanish amounts, no supplier ids.
const changedInErp = makeIban('ES', '99997777000000000071');   // Copate: the account changed straight in the ERP
const paidByHand = makeIban('ES', '99996666000000000061');     // Albacete: the invoice's account, paid by hand
const EXTRACTO = [
  'Fecha;Beneficiario;IBAN;Importe;Divisa;Concepto;Estado',
  `10/12/2026;Acme Supplies S.L.;${changedInErp};100.000,00;EUR;Factura 2026-117;Ejecutada`,
  `10/12/2026;Bluewave Cloud Ltd;${paidByHand};47.190,00;EUR;Factura INV-2026-0042;Ejecutada`,
  `10/12/2026;Luma Print S.r.l.;${v('V-LUMA').verifiedIban};3.150,00;EUR;Factura LP-2291;Ejecutada`,
  `10/12/2026;Orbis Facility Services;${v('V-ORBI').verifiedIban};22.000,00;EUR;Factura OR-88;Ejecutada`,
].join('\n');

test('a bank export with payments the gate did not clear: one comment lists each, masked, and the issue gets a searchable state', async () => {
  const { store, jira } = await demoSite();
  const before = await store.listVendors();
  const key = jira.ticket('Extracto de pagos 10/12/2026', EXTRACTO);
  const r = await onIssueCreatedFor(store, jira, key, JUDGE, NOW);
  assert.equal(r.ok, false);
  assert.match(message(r), /3 of 4 payments flagged/);
  const c = comments(jira, key);
  assert.equal(c.length, 1, 'one comment');
  const lines = c[0].split('\n');
  assert.equal(lines[0], 'Payment Gate: bank export checked. 3 of 4 payments flagged: the gate does not clear them (its answer is not PAY).');
  // The page cites §1.1 for an account no supplier has (only known suppliers); the comment cites the same.
  assert.equal(lines[1], `• Line 2: no supplier (the export says Acme Supplies S.L.), ${maskIban(changedInErp)}, 100,000.00 EUR: BLOCK. ${NO_SUPPLIER} (AP-POL-07 §1.1)`);
  assert.equal(lines[2], `• Line 3: no supplier (the export says Bluewave Cloud Ltd), ${maskIban(paidByHand)}, 47,190.00 EUR: BLOCK. ${NO_SUPPLIER} (AP-POL-07 §1.1)`);
  // Paid to the verified account, but while Orbis was on hold: flagged, and the comment says which it is.
  assert.equal(lines[3], `• Line 5: Orbis Facility Services (demo), ${maskIban(v('V-ORBI').verifiedIban)}, 22,000.00 EUR: HOLD. Payments to this supplier are frozen while a bank-detail change is being verified. (AP-POL-07 §3.2) It went to the verified account on file, while the supplier was on hold.`);
  assert.equal(lines.length, 5);
  assert.match(lines[4], /already left the bank: the gate cannot stop or undo them/);
  assert.doesNotMatch(c[0], /Luma/, 'the payment the gate clears is not listed');
  assertMasked(c[0], [changedInErp, paidByHand, ...VENDORS.map((x) => x.verifiedIban)]);

  const t = jira.issues.get(key)!;
  assert.deepEqual(t.props[EXPORT_PROP], { state: 'FLAGGED', payments: 4, flagged: 3, unreadable: 0 });
  assert.equal(t.props[STATUS_PROP], undefined);
  assert.equal(t.props[SUGGEST_PROP], undefined, 'not offered as a bank-detail change');
  assert.deepEqual(await store.listVendors(), before, 'nothing is held, released or undone');
  assert.equal((await appIssue(store, jira, key)).kind, 'none', 'the gate does not take the issue in');
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  assert.match(manifest, new RegExp(`propertyKey: ${EXPORT_PROP}\\s+values:\\s+- path: state\\s+type: string\\s+searchAlias: paymentGateExport\\s`), 'searchable: paymentGateExport = FLAGGED');
});

test('a SEPA pain.001 export is read the same way, and a supplier on hold paid on its verified account is flagged too', async () => {
  const { store, jira } = await demoSite();
  const key = jira.ticket('Payments sent 10-Dec-2026', samplePaymentFile('pain.001'));
  await onIssueCreatedFor(store, jira, key, JUDGE, NOW);
  assert.deepEqual(jira.issues.get(key)!.props[EXPORT_PROP], { state: 'FLAGGED', payments: 5, flagged: 3, unreadable: 0 });
  const lines = comments(jira, key)[0].split('\n');
  assert.match(lines[0], /3 of 5 payments flagged/);
  assert.equal(lines[1], `• Line 3: Nordlicht Logistik GmbH (demo), ${maskIban(v('V-NORD').verifiedIban)}, 6,400.00 EUR: HOLD. Payments to this supplier are frozen while a bank-detail change is being verified. (AP-POL-07 §3.2) It went to the verified account on file, while the supplier was on hold.`);
  assert.equal(lines[2], `• Line 4: Acme Supplies S.L. (demo), ${maskIban(ACME_FRAUD)}, 48,250.00 EUR: HOLD. This is the new account from a bank-detail change that is not verified yet. (AP-POL-07 §3.2)`);
  assert.match(lines[3], /^• Line 5: no supplier \(the export says Orbis Facility Services\), FR•• •••• 8888, 22,000\.00 EUR: BLOCK\./);
  assertMasked(lines.join('\n'), accountsIn(samplePaymentFile('csv')));
});

test('an export where every payment went to an account the gate cleared gets one short line', async () => {
  const { store, jira } = await demoSite();
  const key = jira.ticket('BANK EXPORT 10-Dec-2026', [
    'name;iban;amount;currency',
    `Bluewave Cloud Ltd;${v('V-BLUE').verifiedIban};12900.00;EUR`,
    `Luma Print S.r.l.;${v('V-LUMA').verifiedIban};3150.00;EUR`,
  ].join('\n'));
  await onIssueCreatedFor(store, jira, key, JUDGE, NOW);
  assert.deepEqual(jira.issues.get(key)!.comments, [[['Payment Gate: bank export checked: every payment (2) went to an account the gate cleared.']]], 'one comment of one line');
  assert.deepEqual(jira.issues.get(key)!.props[EXPORT_PROP], { state: 'CLEAR', payments: 2, flagged: 0, unreadable: 0 });
});

test('the same payment twice (18-dec): the file check and the export comment name the repeated line; no answer changes', async () => {
  const { store, jira } = await demoSite();
  const blue = `Bluewave Cloud Ltd;${v('V-BLUE').verifiedIban};12900.00;EUR`;
  const file = ['name;iban;amount;currency', blue, `Luma Print S.r.l.;${v('V-LUMA').verifiedIban};3150.00;EUR`, blue.replace('12900.00', '12.900,00')].join('\n');
  const check = await checkPaymentFile(store, file, JUDGE);
  assert.deepEqual(check.rows.map((r) => r.decision), ['PAY', 'PAY', 'PAY'], 'a warning, not a gate decision');
  assert.deepEqual(check.repeats, ['Line 4 repeats line 2: same supplier, account, amount and currency.']);
  // Another amount is not a repeat, and a file without one has no list.
  assert.equal((await checkPaymentFile(store, file.replace('12.900,00', '12.900,01'), JUDGE)).repeats, undefined);
  // A line with no currency is paid in the account's own (18-dec review): it matches EUR, and USD does not.
  const blank = file.replace(/12\.900,00;EUR$/, '12.900,00;');
  assert.deepEqual((await checkPaymentFile(store, blank, JUDGE)).repeats, ['Line 4 repeats line 2: same supplier, account, amount and currency.']);
  assert.equal((await checkPaymentFile(store, file.replace(/12\.900,00;EUR$/, '12.900,00;USD'), JUDGE)).repeats, undefined);
  assert.equal((await checkPaymentFile(store, samplePaymentFile('csv'), JUDGE)).repeats, undefined);

  const key = jira.ticket('BANK EXPORT 10-Dec-2026', file);
  await onIssueCreatedFor(store, jira, key, JUDGE, NOW);
  assert.deepEqual(comments(jira, key), [[
    'Payment Gate: bank export checked: every payment (3) went to an account the gate cleared.',
    'Paid twice? One line repeats an earlier one:',
    '• Line 4 repeats line 2: same supplier, account, amount and currency.',
    'If they are not two invoices, ask the bank to recall one, and tell the supplier.',
  ].join('\n')]);
  assert.deepEqual(jira.issues.get(key)!.props[EXPORT_PROP], { state: 'CLEAR', payments: 3, flagged: 0, unreadable: 0, repeated: 1 });
});

test('Jira sending the same event twice writes nothing twice', async () => {
  const { store, jira } = await demoSite();
  const key = jira.ticket('Bank export 10-Dec-2026', sampleBankExport());
  await onIssueCreatedFor(store, jira, key, JUDGE, NOW);
  const writes = jira.writes;
  const again = await onIssueCreatedFor(store, jira, key, JUDGE, LATER);
  assert.match(message(again), /already checked/);
  assert.equal(jira.writes, writes, 'no property and no comment written again');
  assert.equal(jira.issues.get(key)!.comments.length, 1);
  assert.deepEqual(jira.issues.get(key)!.props[EXPORT_PROP], { state: 'FLAGGED', payments: 3, flagged: 2, unreadable: 0 });
});

test("an ordinary ticket, a bank-detail change sent by email and the app's own issues are not exports", async () => {
  // Only the summary names an export, in any case, as whole words.
  for (const s of ['Bank export 10-Dec-2026', 'bank-exports for the audit', 'PAYMENTS SENT yesterday', 'Fwd: Extracto de pagos', 'Extractos de noviembre']) {
    assert.ok(BANK_EXPORT.test(s), s);
  }
  for (const s of ['Change of bank details', 'Fwd: Change of bank details', 'Extractor fan in the server room', 'Export the bank holidays', 'Laptop for the new hire']) {
    assert.ok(!BANK_EXPORT.test(s), s);
  }
  assert.equal(bankExportIn('Laptop for the new hire\nThe bank export is attached.'), undefined, 'the description does not count');
  assert.deepEqual(bankExportIn('Bank export 10-Dec-2026'), { description: '', first: true }, 'an export issue with no description: an empty export');

  const { store, jira } = await demoSite();
  const laptop = jira.ticket('Laptop for the new hire', 'A 14-inch laptop, please.');
  await onIssueCreatedFor(store, jira, laptop, JUDGE, NOW);
  assert.deepEqual(jira.issues.get(laptop)!.comments, []);
  assert.deepEqual(jira.issues.get(laptop)!.props, {});
  // The fraud email of "Try it in 60 seconds": the same suggestion as before, no export check.
  const email = jira.ticket(TRY_IT_TICKET.summary, TRY_IT_TICKET.description.join('\n'));
  await onIssueCreatedFor(store, jira, email, JUDGE, NOW);
  assert.deepEqual(jira.issues.get(email)!.props, { [SUGGEST_PROP]: { supplier: 'Luma Print S.r.l. (demo)' } });
  assert.equal(comments(jira, email).length, 1);
  assert.match(comments(jira, email)[0], /this ticket gives an account for Luma Print S\.r\.l\. \(demo\) that is not the one on file \(GB•• •••• 5432\)\. Nothing is held yet\./);
  // The app's own issues (the requests, the payment run, the work history), when Jira sends their event again.
  for (const k of Object.values(await store.getDemoIssues())) {
    const n = jira.issues.get(k)!.comments.length;
    await onIssueCreatedFor(store, jira, k, JUDGE, LATER);
    assert.equal(jira.issues.get(k)!.props[EXPORT_PROP], undefined, k);
    assert.equal(jira.issues.get(k)!.comments.length, n, k);
  }
});

test('a summary that opens with the words (after Fwd:, Fw: or RV:) makes an export; one that only mentions them needs a payment line the check can read', async () => {
  for (const s of ['Bank export 10-Dec-2026', 'payments sent 10/12', 'EXTRACTO de pagos', 'Fwd: Bank export 10-Dec-2026', 'FW: Payments sent', 'RV: Extracto de pagos', 'Fwd: Fwd:bank-export']) {
    assert.equal(bankExportIn(`${s}\nx`)?.first, true, s);
  }
  for (const s of ['Why were no payments sent?', "Yesterday's bank export", 'Re: Bank export 10-Dec-2026', '[EXTERNAL] Extracto de pagos']) {
    assert.equal(bankExportIn(`${s}\nx`)?.first, false, s);
  }

  const { store, jira } = await demoSite();
  const nothing = (k: string) => assert.deepEqual([jira.issues.get(k)!.props, jira.issues.get(k)!.comments], [{}, []], k);
  // Only mentioned, and nothing the check can read: an ordinary ticket, exactly as before.
  const why = jira.ticket('Why were no payments sent?', 'The supplier says it has not been paid since Monday. Can someone check?');
  assert.equal(message(await onIssueCreatedFor(store, jira, why, JUDGE, NOW)), 'Not a bank-detail change request.');
  nothing(why);
  const noAmounts = jira.ticket('Re: Bank export 10-Dec-2026', ['Date;Beneficiary;Account number;Total paid', '2026-12-10;Bluewave Cloud Ltd;12345678;12900.00'].join('\n'));
  assert.equal(message(await onIssueCreatedFor(store, jira, noAmounts, JUDGE, NOW)), 'Not a bank-detail change request.');
  nothing(noAmounts);
  // One with a new account for a supplier gets the same suggestion as before, and no export check.
  const email = jira.ticket('Why were no payments sent?', TRY_IT_TICKET.description.join('\n'));
  await onIssueCreatedFor(store, jira, email, JUDGE, NOW);
  assert.deepEqual(jira.issues.get(email)!.props, { [SUGGEST_PROP]: { supplier: 'Luma Print S.r.l. (demo)' } });
  assert.equal(comments(jira, email).length, 1);
  assert.match(comments(jira, email)[0], /this ticket gives an account for Luma Print S\.r\.l\. \(demo\) that is not the one on file/);

  // Only mentioned, over payment lines the check reads: an export.
  const told = jira.ticket("Yesterday's bank export, as the bank sent it", sampleBankExport());
  assert.match(message(await onIssueCreatedFor(store, jira, told, JUDGE, NOW)), /2 of 3 payments flagged/);
  assert.deepEqual(jira.issues.get(told)!.props[EXPORT_PROP], { state: 'FLAGGED', payments: 3, flagged: 2, unreadable: 0 });
  // Opening with the words, after a forward's prefix: an export whatever it holds, so an unreadable one says so.
  const empty = jira.ticket('Fwd: Bank export 10-Dec-2026', '');
  await onIssueCreatedFor(store, jira, empty, JUDGE, NOW);
  assert.match(comments(jira, empty)[0], /^Payment Gate: this bank export could not be read/);
  assert.equal((jira.issues.get(empty)!.props[EXPORT_PROP] as { state: string }).state, 'UNREADABLE');
  const rv = jira.ticket('RV: Extracto de pagos 10/12/2026', EXTRACTO);
  assert.match(message(await onIssueCreatedFor(store, jira, rv, JUDGE, NOW)), /3 of 4 payments flagged/);
});

test('an export never also gets the bank-detail-change suggestion, and its panel shows a note instead of the form', async () => {
  const { store, jira } = await demoSite();
  // One payment to Acme's new account, tab-separated (so the draft reads its IBAN too): on an ordinary
  // ticket, the gate offers to log it as a bank-detail change.
  const oneLine = ['name\tiban\tamount\tcurrency', `Acme Supplies S.L.\t${ACME_FRAUD}\t48250.00\tEUR`].join('\n');
  const asked = jira.ticket('Question about an Acme payment', oneLine);
  assert.equal(message(await onIssueCreatedFor(store, jira, asked, JUDGE, NOW)), 'A new account for Acme Supplies S.L. (demo): the panel offers to log it.');
  const offered = await issueView(store, jira, asked, JUDGE);
  assert.ok(offered.kind === 'none' && offered.draft?.vendorId === 'V-ACME' && offered.bankExport === undefined, 'there, the panel offers the form');

  for (const summary of ['Bank export 10-Dec-2026', "Acme: yesterday's bank export"]) {
    const key = jira.ticket(summary, oneLine);
    assert.match(message(await onIssueCreatedFor(store, jira, key, JUDGE, NOW)), /1 of 1 payments? flagged/, summary);
    await onIssueCreatedFor(store, jira, key, JUDGE, LATER);   // and when Jira sends the event again
    const t = jira.issues.get(key)!;
    assert.equal(t.props[SUGGEST_PROP], undefined, summary);
    assert.equal(t.comments.length, 1, summary);
    assert.match(comments(jira, key)[0], /^Payment Gate: bank export checked\. 1 of 1 payment flagged/);
    assert.doesNotMatch(comments(jira, key)[0], /ticket gives an account|panel offers/);
    assert.deepEqual(await issueView(store, jira, key, JUDGE), { kind: 'none', bankExport: "This issue is a bank export: the gate's check is in its comment." }, summary);
  }
});

test('Jira refusing the comment, the property or the text never throws out of the trigger', async () => {
  const { store, jira } = await demoSite();
  jira.failComments = true;
  const a = jira.ticket('Bank export 10-Dec-2026', sampleBankExport());
  assert.match(message(await onIssueCreatedFor(store, jira, a, JUDGE, NOW)), /2 of 3 payments flagged/);
  assert.equal(jira.issues.get(a)!.comments.length, 0);
  assert.deepEqual(jira.issues.get(a)!.props[EXPORT_PROP], { state: 'FLAGGED', payments: 3, flagged: 2, unreadable: 0 }, 'the searchable state is still written');
  jira.failComments = false;
  jira.failProps = true;
  const b = jira.ticket('Bank export 10-Dec-2026', sampleBankExport());
  await onIssueCreatedFor(store, jira, b, JUDGE, NOW);
  assert.equal(jira.issues.get(b)!.props[EXPORT_PROP], undefined);
  assert.equal(jira.issues.get(b)!.comments.length, 1, 'the comment still goes');
  // No text: nothing to check, and the ticket is read once, as an ordinary ticket was before (no second try).
  jira.failProps = false;
  jira.failText = true;
  const c = jira.ticket('Bank export 10-Dec-2026', sampleBankExport());
  const reads = jira.textReads;
  assert.equal(message(await onIssueCreatedFor(store, jira, c, JUDGE, NOW)), 'Not a bank-detail change request.');
  assert.equal(jira.textReads - reads, 1);
  assert.deepEqual([jira.issues.get(c)!.props, jira.issues.get(c)!.comments], [{}, []]);
});

test('an unreadable export says so and lists its lines as the page does; it is never called all clear', async () => {
  const { store, jira } = await demoSite();
  const none = jira.ticket('Bank export 10-Dec-2026', ['Date;Beneficiary;Account number;Total paid', '2026-12-10;Bluewave Cloud Ltd;12345678;12900.00'].join('\n'));
  await onIssueCreatedFor(store, jira, none, JUDGE, NOW);
  assert.deepEqual(comments(jira, none), [[
    'Payment Gate: this bank export could not be read, so no payment in it was checked:',
    '• Line 1: Missing columns: iban, amount. Expected headers like: supplier id, iban, amount, currency.',
    'The description must hold only the export, as the bank gives it: CSV with an IBAN and an amount column, or SEPA pain.001 XML.',
  ].join('\n')]);
  assert.deepEqual(jira.issues.get(none)!.props[EXPORT_PROP], { state: 'UNREADABLE', payments: 0, flagged: 0, unreadable: 1 });

  const empty = jira.ticket('Bank export 10-Dec-2026', '');
  await onIssueCreatedFor(store, jira, empty, JUDGE, NOW);
  assert.match(comments(jira, empty)[0], /could not be read[\s\S]*Line 1: The file needs a header row and at least one payment\./);
  assert.equal((jira.issues.get(empty)!.props[EXPORT_PROP] as { state: string }).state, 'UNREADABLE');

  // One line it cannot read: the other is checked, and the export is not all clear.
  const header = 'name;iban;amount;currency';
  const blue = `Bluewave Cloud Ltd;${v('V-BLUE').verifiedIban};12900.00;EUR`;
  const odd = `Luma Print S.r.l.;${v('V-LUMA').verifiedIban};1.250;EUR`;
  const part = jira.ticket('Bank export 10-Dec-2026', [header, blue, odd].join('\n'));
  await onIssueCreatedFor(store, jira, part, JUDGE, NOW);
  assert.deepEqual(comments(jira, part), [[
    'Payment Gate: bank export checked: the payment it could read went to an account the gate cleared, but 1 line could not be read, so it was not checked:',
    '• Line 3: The amount "1.250" is not a positive number, or could be read two ways (write 1250 or 1250.00).',
  ].join('\n')]);
  assert.deepEqual(jira.issues.get(part)!.props[EXPORT_PROP], { state: 'UNREADABLE', payments: 1, flagged: 0, unreadable: 1 });

  // With a flagged line too: the flagged lines first, then the ones it could not read.
  const both = jira.ticket('Bank export 10-Dec-2026', [header, `Acme Supplies S.L.;${ACME_FRAUD};48250.00;EUR`, odd].join('\n'));
  await onIssueCreatedFor(store, jira, both, JUDGE, NOW);
  const lines = comments(jira, both)[0].split('\n');
  assert.match(lines[0], /1 of 1 payment flagged: the gate does not clear it/);
  assert.match(lines[1], /^• Line 2: Acme Supplies S\.L\. \(demo\), LT•• •••• 0666, 48,250\.00 EUR: HOLD\./);
  assert.equal(lines[2], '1 line could not be read, so it was not checked:');
  assert.match(lines[3], /^• Line 3: The amount "1\.250"/);
  assert.match(lines[4], /already left the bank/);
  assert.deepEqual(jira.issues.get(both)!.props[EXPORT_PROP], { state: 'FLAGGED', payments: 1, flagged: 1, unreadable: 1 });
});

test('no full account in the comment, even one the export quotes in a name, an amount or a currency', async () => {
  const quoted = makeIban('ES', '99995555000000000051');
  const spaced = quoted.replace(/(.{4})/g, '$1 ').trim();   // as people write it: groups of four
  assert.equal(maskAccountsIn(`IBAN ${spaced} paid`), `IBAN ${maskIban(quoted)} paid`, 'it ends at its country\'s length: the next word stays');
  assert.equal(maskAccountsIn(`${quoted}${paidByHand}`), `${maskIban(quoted)}${maskIban(paidByHand)}`, 'two accounts glued together: both masked');
  assert.equal(maskAccountsIn(`${quoted.slice(0, 6).toLowerCase()}​${quoted.slice(6)}`), maskIban(quoted), 'nor does an invisible character, or lower case');
  assert.equal(maskAccountsIn(`ES ${spaced.slice(2)}`), `ES ${maskIban(spaced.slice(2))}`, 'and its digits are masked when the country stands apart');
  for (const words of [
    'Only the first 500 payments are checked.',
    'The amount "1.250" is not a positive number, or could be read two ways (write 1250 or 1250.00).',
    "The file's header says CtrlSum 125000.00, but its payments add up to 1250000.00.",
    'Paid on 10/12/2026 to Acme Supplies S.L., 1,250,000.00 EUR, reference INV-2026-0042.',
  ]) assert.equal(maskAccountsIn(words), words, 'words, amounts, dates and references stay');

  const { store, jira } = await demoSite();
  const key = jira.ticket('Bank export 10-Dec-2026', [
    'name;iban;amount;currency',
    `Pay to ${spaced.slice(0, 7)}​${spaced.slice(7)};${paidByHand};500.00;EUR`,   // the payee's name holds an account
    `Acme Supplies S.L.;${ACME_FRAUD};${spaced};EUR`,                                  // the amount cell holds one
    `Acme Supplies S.L.;${ACME_FRAUD};250.00;${quoted}`,                                // and the currency cell
  ].join('\n'));
  await onIssueCreatedFor(store, jira, key, JUDGE, NOW);
  const c = comments(jira, key)[0];
  assert.match(c, /no supplier \(the export says Pay to ES•• •••• 0051\)/);
  assert.match(c, /Line 3: The amount "ES•• •••• 0051" is not a positive number/);
  assertMasked(c, [quoted, paidByHand, ACME_FRAUD]);
});

test('the sample export for judges: after "Set up demo", 1 PAY and 2 flagged, one line per case, invented accounts only', async () => {
  const { store, jira } = await demoSite();
  const sample = sampleBankExport();
  assert.equal(sample.split('\n').length, 4, 'a header and one line per case');
  const check = await checkPaymentFile(store, sample, JUDGE);
  assert.deepEqual(check.rejected, []);
  assert.deepEqual(check.rows.map((r) => r.decision), ['PAY', 'HOLD', 'BLOCK']);
  assert.match(check.rows[1].reason, /new account from a bank-detail change that is not verified yet/);
  assert.equal(check.rows[2].reason, NO_SUPPLIER);
  const accounts = accountsIn(sample);
  const demo = new Set([...VENDORS.map((x) => x.verifiedIban), ...CHANGE_REQUESTS.map((c) => c.req.newIban)].map(normalizeIban));
  assert.deepEqual(accounts.map((a) => demo.has(a)), [true, true, false]);
  assert.ok(accountsIn(samplePaymentFile('csv')).includes(accounts[2]), "the third is the sample payment file's account that no supplier has");

  // As the README's full route says (docs/ROUTE.md since 12-dec): an issue with the summary "Bank export 10-Dec-2026" and this description.
  const readme = ['../README.md', '../docs/ROUTE.md', '../docs/FEATURES.md'].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n');
  for (const line of sample.split('\n')) assert.ok(readme.includes(line), `README: ${line}`);
  const key = jira.ticket('Bank export 10-Dec-2026', sample);
  await onIssueCreatedFor(store, jira, key, JUDGE, NOW);
  assert.deepEqual(jira.issues.get(key)!.props[EXPORT_PROP], { state: 'FLAGGED', payments: 3, flagged: 2, unreadable: 0 });
  const c = comments(jira, key)[0];
  assert.match(c, /2 of 3 payments flagged/);
  assert.match(c, /Line 3: Acme Supplies S\.L\. \(demo\), LT•• •••• 0666, 48,250\.00 EUR: HOLD\./);
  assert.match(c, /Line 4: no supplier \(the export says Orbis Facility Services\), FR•• •••• 8888, 22,000\.00 EUR: BLOCK\./);
  assert.doesNotMatch(c, /Bluewave/);
  assertMasked(c, accounts);
});

test('a line named as one supplier that pays another supplier\'s account says both names, here and on the Payment files page (11-dec)', async () => {
  const { store, jira } = await demoSite();
  // Loose on purpose: a bank's spelling of the same supplier is not "another name".
  assert.equal(namedOtherwise('ACME SUPPLIES SL', 'Acme Supplies S.L. (demo)'), false);
  assert.equal(namedOtherwise('LUMA PRINT SRL', 'Luma Print S.r.l. (demo)'), false);
  assert.equal(namedOtherwise('Bluewave Cloud Ltd', 'Acme Supplies S.L. (demo)'), true);
  assert.equal(namedOtherwise(undefined, 'Acme Supplies S.L. (demo)'), false);
  const text = ['name;iban;amount;currency', `Bluewave Cloud Ltd;${ACME_FRAUD};48250.00;EUR`, `ACME SUPPLIES SL;${v('V-ACME').verifiedIban};1200.00;EUR`].join('\n');
  const check = await checkPaymentFile(store, text, JUDGE);
  assert.equal(check.rows[0].supplier, 'Acme Supplies S.L. (demo)');
  assert.equal(check.rows[0].named, 'Bluewave Cloud Ltd');
  assert.equal(check.rows[1].named, undefined, 'the same supplier, spelled by the bank');
  const key = jira.ticket('Bank export 10-Dec-2026', text);
  await onIssueCreatedFor(store, jira, key, JUDGE, NOW);
  const [c] = comments(jira, key);
  assert.match(c, /Line 2: Acme Supplies S\.L\. \(demo\) \(the export says Bluewave Cloud Ltd\), LT•• •••• 0666, 48,250\.00 EUR: HOLD\./);
  assert.doesNotMatch(c, /the export says ACME/);
});
