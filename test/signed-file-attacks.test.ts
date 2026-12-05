// Adversarial review of the signed file for the bank (6-dec): look-alike and hidden characters in an
// account, an IBAN in lower case or with spaces, the same payments in another order or one copied twice,
// a signature reused on another file, and the control totals (NbOfTxs, CtrlSum) before and after cleaning.
// Whatever happens to the file, "Verify before upload" never says SIGNED for anything but the signed file,
// and what it says changed is what really changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import { onIssueCreatedFor, runFromFile, setupSite, validateIssue } from '../src/forge/site.ts';
import { canPayInput, canPayTool, checkPaymentFile } from '../src/forge/handlers.ts';
import { approveFile, approveRelease, verifyFile } from '../src/forge/releases.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';
import { verifyBankFile } from '../scripts/verify-bank-file.mjs';

const NOW = '2026-12-07T09:00:00Z';
const LATER = '2026-12-07T09:20:00Z';

class FakeJira implements JiraPort {
  issues = new Map<string, { props: Record<string, unknown> }>();
  async findProject(): Promise<ProjectRef> { return { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' }; }
  async createIssue(input: { project: ProjectRef; properties: { key: string; value: unknown }[] }) {
    const key = `PAY-${this.issues.size + 1}`;
    this.issues.set(key, { props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])) });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) { this.issues.get(k)!.props[prop] = structuredClone(value); }
  async isAdmin(_accountId: string) { return true; }
}

// The judge's demo: Acme, Orbis and Nordlicht have a change open; Bluewave and Luma can be paid.
async function demo() {
  const store = new MemoryStore();
  const r = await setupSite(store, new FakeJira(), NOW);
  assert.ok(r.ok);
  for (const k of r.created) await onIssueCreatedFor(store, new FakeJira(), k, 'app-user', NOW);
  return store;
}

const v = (id: string) => VENDORS.find((x) => x.id === id)!;
const BLUE = v('V-BLUE').verifiedIban;
const LUMA = v('V-LUMA').verifiedIban;
const ACME_FRAUD = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req.newIban;

const csv = (rows: [string, string, string][]) => ['name;iban;amount;currency', ...rows.map(([n, i, a]) => `${n};${i};${a};EUR`)].join('\n');
const B1: [string, string, string] = ['Bluewave Cloud Ltd', BLUE, '12900.00'];
const L1: [string, string, string] = ['Luma Print S.r.l.', LUMA, '3150.00'];
const B2: [string, string, string] = ['Bluewave Cloud Ltd', BLUE, '450.00'];

/** Approved by alice, signed with the demo CFO: the release as the page shows it. */
async function sign(store: MemoryStore, text: string) {
  const first = await approveFile(store, text, 'alice', NOW);
  assert.ok(first.ok, 'message' in first ? first.message : '');
  const second = await approveRelease(store, first.release.id, 'alice', LATER, 'demo-cfo');
  assert.ok(second.ok, 'message' in second ? second.message : '');
  assert.equal(second.release.state, 'SIGNED');
  return second.release;
}

test('look-alike or hidden characters in an account of the signed file: never SIGNED, and that line is never PAY', async () => {
  const store = await demo();
  const r = await sign(store, csv([B1, L1, B2]));
  const at = r.file!.indexOf(BLUE);
  const tricks: [string, string][] = [
    ['a Cyrillic \u0406 for the Latin I', `\u0406${BLUE.slice(1)}`],
    ['a zero-width space', `${BLUE.slice(0, 4)}\u200B${BLUE.slice(4)}`],
    ['a full-width zero', BLUE.replace(/0(?=[^0]*$)/, '\uFF10')],
    ['a dotless \u0131, which upper-cases to I', `\u0131${BLUE.slice(1)}`],
    ['a right-to-left override', `${BLUE.slice(0, 4)}\u202E${BLUE.slice(4)}`],
    ['a soft hyphen', `${BLUE.slice(0, 8)}\u00AD${BLUE.slice(8)}`],
  ];
  for (const [what, account] of tricks) {
    const changed = r.file!.slice(0, at) + account + r.file!.slice(at + BLUE.length);
    const check = await verifyFile(store, changed, 'alice');
    assert.equal(check.verdict, 'CHANGED', what);
    assert.ok('lines' in check && check.lines?.some((l) => l.startsWith('Line 2')), `${what}: line 2 must not pass: ${JSON.stringify(check)}`);
    assert.ok('changes' in check && check.changes?.some((c) => /^Line 2 \(Bluewave Cloud Ltd \(demo\)\): the account contains /.test(c)), `${what}: ${JSON.stringify(check)}`);
    const row = (await checkPaymentFile(store, changed, 'alice')).rows.find((x) => x.line === 2)!;
    assert.equal(row.decision, 'BLOCK', what);
    assert.match(row.reason, /^The account contains .*type it again by hand\.$/, what);
    assert.equal(verifyBankFile(changed, r.signatureFile!).ok, false, what);
  }
  // An AI agent that asks with such an account gets the same answer.
  const agent = await canPayTool(store, canPayInput({ vendorId: 'V-BLUE', iban: tricks[1][1], amount: 100 }), 'claude-ap-agent', NOW);
  assert.equal(agent.decision, 'BLOCK');
  assert.match(agent.reasons[0], /invisible character \(U\+200B\)/);
  // A payment run made from such a file stays blocked at "Done": the run keeps the account as written.
  const jira = new FakeJira();
  const zeroWidth = r.file!.slice(0, at) + tricks[1][1] + r.file!.slice(at + BLUE.length);
  const run = await runFromFile(store, jira, zeroWidth, 'alice', NOW);
  assert.ok(run.ok);
  if (!run.ok) return;
  const release = await validateIssue(store, jira, run.issueKey, 'treasury');
  assert.equal(release.result, false);
  assert.match(String((release as { errorMessage?: string }).errorMessage), /Bluewave Cloud Ltd \(demo\) \[V-BLUE\] BLOCK/);
});

test('an IBAN in lower case or with spaces is the same account: it can be signed; written another way afterwards, the file is not the signed one', async () => {
  const store = await demo();
  const spaced = BLUE.toLowerCase().replace(/(.{4})(?=.)/g, '$1 ');
  const r = await sign(store, csv([[B1[0], spaced, B1[2]], L1]));
  assert.match(r.payments[0].account, /^IE•• •••• \d{4}$/, 'the page shows it masked, as usual');
  assert.equal((await verifyFile(store, r.file!, 'bob')).verdict, 'SIGNED');
  const rewritten = r.file!.replace(spaced, BLUE);
  const check = await verifyFile(store, rewritten, 'bob');
  assert.equal(check.verdict, 'CHANGED');
  assert.deepEqual('changes' in check ? check.changes : [], ['The payments are the same, but other text in the file changed (for example how an account is written, a reference, a date or a total).']);
});

test('the same payments in another order: not the signed file, and verify says it is only the order', async () => {
  const store = await demo();
  const r = await sign(store, csv([B1, L1, B2]));
  const check = await verifyFile(store, csv([L1, B1, B2]), 'bob');
  assert.equal(check.verdict, 'CHANGED');
  assert.deepEqual('changes' in check ? check.changes : [], ['The same payments as the signed file, in another order.']);
  assert.equal(verifyBankFile(csv([L1, B1, B2]), r.signatureFile!).ok, false);
});

test('a payment copied twice: not the signed file, and verify names the copy', async () => {
  const store = await demo();
  await sign(store, csv([B1, L1, B2]));
  const check = await verifyFile(store, csv([B1, L1, B2, B1]), 'bob');
  assert.equal(check.verdict, 'CHANGED');
  assert.deepEqual('changes' in check ? check.changes : [], ['Line 5: a payment nobody approved: Bluewave Cloud Ltd, IE•• •••• 0003, 12,900.00 (the same as line 2: it would be paid twice).']);
});

test('an unreadable line does not shift the comparison: only that line is named', async () => {
  const store = await demo();
  await sign(store, csv([B1, L1, B2]));
  const check = await verifyFile(store, csv([B1, [L1[0], L1[1], '3.150'], B2]), 'bob');
  assert.equal(check.verdict, 'CHANGED');
  assert.deepEqual('changes' in check ? check.changes : [], ['Line 3 of the signed file (Luma Print S.r.l. (demo)) cannot be read in this file.']);
  assert.ok('lines' in check && check.lines?.some((l) => /^Line 3: The amount "3\.150"/.test(l)), JSON.stringify(check));
  // An unreadable line added between signed lines is named too, never "the payments are the same".
  const added = await verifyFile(store, csv([B1, ['Someone', LUMA, '9.999'], L1, B2]), 'bob');
  assert.equal(added.verdict, 'CHANGED');
  assert.deepEqual('changes' in added ? added.changes : [], ['Line 3 cannot be read, and it is not one of the signed payments.']);
});

test('a signature belongs to one file: reused on another signed file, or on a file with a payment added, it fails', async () => {
  const store = await demo();
  const a = await sign(store, csv([B1, L1]));
  const b = await sign(store, csv([B2]));
  assert.ok(verifyBankFile(a.file!, a.signatureFile!).ok && verifyBankFile(b.file!, b.signatureFile!).ok);
  assert.match(verifyBankFile(b.file!, a.signatureFile!).reason!, /not the signed file/);
  assert.match(verifyBankFile(a.file!, b.signatureFile!).reason!, /not the signed file/);
  assert.match(verifyBankFile(`${a.file!.trim()}\n${B2.join(';')};EUR`, a.signatureFile!).reason!, /not the signed file/);
  // In the app each file is looked up by its own fingerprint: b verifies with b's signature, never a's.
  const check = await verifyFile(store, b.file!, 'bob');
  assert.equal(check.verdict, 'SIGNED');
  assert.equal('release' in check ? check.release?.id : '', b.id);
});

// pain.001 files for the control totals.
const t = (name: string, inner: string) => `<${name}>${inner}</${name}>`;
const tx = (iban: string, amount: string, note = '') =>
  t('CdtTrfTxInf', t('Amt', `<InstdAmt Ccy="EUR">${amount}</InstdAmt>`) + t('CdtrAcct', t('Id', t('IBAN', iban))) + (note ? t('RmtInf', t('Ustrd', note)) : ''));
const pain = (head: string, blocks: string[]) => [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09"><CstmrCdtTrfInitn>',
  t('GrpHdr', t('MsgId', 'M-6') + head),
  ...blocks,
  '</CstmrCdtTrfInitn></Document>',
].join('\n');

test('after cleaning, every NbOfTxs and CtrlSum adds up to the cents, a decoy total in CDATA is not counted, and the signed total is the file\'s CtrlSum', async () => {
  const store = await demo();
  const decoy = '<![CDATA[<NbOfTxs>9</NbOfTxs><CtrlSum>9.99</CtrlSum>]]>';
  const file = pain(t('NbOfTxs', '4') + t('CtrlSum', '4234.86'), [
    t('PmtInf', t('PmtInfId', 'P-1') + t('NbOfTxs', '2') + t('CtrlSum', '3000.10') + tx(BLUE, '0.10', decoy) + tx(ACME_FRAUD, '3000.00')),
    t('PmtInf', t('PmtInfId', 'P-2') + t('NbOfTxs', '2') + t('CtrlSum', '1234.76') + tx(LUMA, '0.20') + tx(BLUE, '1234.56')),
  ]);
  const check = await checkPaymentFile(store, file, 'alice');
  assert.deepEqual(check.rows.map((x) => x.decision), ['PAY', 'HOLD', 'PAY', 'PAY']);
  const r = await sign(store, file);
  const bank = r.file!;
  assert.ok(bank.includes(t('GrpHdr', t('MsgId', 'M-6') + t('NbOfTxs', '3') + t('CtrlSum', '1234.86'))), bank);
  assert.ok(bank.includes(t('PmtInfId', 'P-1') + t('NbOfTxs', '1') + t('CtrlSum', '0.10')), bank);
  assert.ok(bank.includes(t('PmtInfId', 'P-2') + t('NbOfTxs', '2') + t('CtrlSum', '1234.76')), bank);
  assert.ok(bank.includes('&lt;NbOfTxs&gt;9&lt;/NbOfTxs&gt;'), 'the decoy stays as text, never as a total');
  assert.equal(r.total, '1,234.86 EUR', 'what the two people signed is what the file\'s header says');
  assert.equal((await verifyFile(store, bank, 'bob')).verdict, 'SIGNED');
  assert.ok(verifyBankFile(bank, r.signatureFile!).ok);
});

test('a pain.001 whose own totals do not match its payments is refused: two people never sign a header that says something else', async () => {
  const store = await demo();
  const two = [tx(BLUE, '12900.00'), tx(LUMA, '3150.00')];
  const cases: [string, string, RegExp][] = [
    ['a payment added without updating NbOfTxs', pain(t('NbOfTxs', '1') + t('CtrlSum', '12900.00'), [t('PmtInf', t('PmtInfId', 'P-1') + two.join(''))]), /NbOfTxs.*1.*2 payments/],
    ['a CtrlSum that is not the sum', pain(t('NbOfTxs', '2') + t('CtrlSum', '99999.00'), [t('PmtInf', t('PmtInfId', 'P-1') + two.join(''))]), /CtrlSum.*99999\.00.*16050\.00/],
    ['a payment block that says 1', pain(t('NbOfTxs', '2'), [t('PmtInf', t('PmtInfId', 'P-1') + t('NbOfTxs', '1') + two.join(''))]), /P-1|payment block/],
  ];
  for (const [what, file, reason] of cases) {
    const check = await checkPaymentFile(store, file, 'alice');
    assert.equal(check.ok, false, what);
    assert.ok(check.rejected.some((x) => reason.test(x.reason)), `${what}: ${JSON.stringify(check.rejected)}`);
    const first = await approveFile(store, file, 'alice', NOW);
    assert.equal(first.ok, false, what);
  }
  // The same file with honest totals passes, and so does one with no totals at all (they are optional).
  for (const file of [pain(t('NbOfTxs', '2') + t('CtrlSum', '16050.00'), [t('PmtInf', t('PmtInfId', 'P-1') + t('NbOfTxs', '2') + t('CtrlSum', '16050.00') + two.join(''))]),
    pain('', [t('PmtInf', t('PmtInfId', 'P-1') + two.join(''))])]) {
    assert.equal((await checkPaymentFile(store, file, 'alice')).ok, true);
  }
});

test('accounts written the usual ways still pass: lower case, spaces, no-break spaces, dashes, dots, tabs or line breaks around them', async () => {
  const store = await demo();
  const [nbsp, narrow, tab, nl] = [0xa0, 0x202f, 9, 10].map((c) => String.fromCharCode(c));
  const forms = [
    BLUE, BLUE.toLowerCase(), BLUE.replace(/(.{4})(?=.)/g, '$1 '), BLUE.replace(/(.{4})(?=.)/g, `$1${nbsp}`),
    BLUE.replace(/(.{4})(?=.)/g, `$1${narrow}`), BLUE.replace(/(.{4})(?=.)/g, '$1-'), BLUE.replace(/(.{4})(?=.)/g, '$1.'), `${tab}${BLUE}${tab}`,
  ];
  for (const iban of [...forms, `${BLUE}${nl}`]) {
    const d = await canPayTool(store, canPayInput({ vendorId: 'V-BLUE', iban, amount: 100 }), 'claude-ap-agent', NOW);
    assert.equal(d.decision, 'PAY', JSON.stringify(iban));
  }
  const check = await checkPaymentFile(store, csv(forms.map((iban, i): [string, string, string] => ['Bluewave Cloud Ltd', iban, `${100 + i}.00`])), 'alice');
  assert.deepEqual(check.rejected, []);
  assert.deepEqual(check.rows.map((x) => x.decision), forms.map(() => 'PAY'));
  // In a pain.001, an account on its own indented line is the usual layout.
  const xml = pain(t('NbOfTxs', '1') + t('CtrlSum', '100.00'), [t('PmtInf', t('PmtInfId', 'P-1') + tx(`${nl}          ${BLUE}${nl}        `, '100.00'))]);
  const sepa = await checkPaymentFile(store, xml, 'alice');
  assert.equal(sepa.ok, true, JSON.stringify(sepa.rejected));
});
