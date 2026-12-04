// The file for the bank (final review, 2-dec): after the check, the same payment file with only the PAY
// lines, so the person can send what is safe now while the rest waits. A pain.001 keeps its structure,
// with its counts and control sums recomputed; checked again, every line of the clean file is PAY.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import { onIssueCreatedFor, samplePaymentFile, setupSite } from '../src/forge/site.ts';
import { checkPaymentFile } from '../src/forge/handlers.ts';
import { makeIban } from '../src/core/iban.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';

const NOW = '2026-12-07T09:00:00Z';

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

// The judge's demo: three suppliers with a bank-detail change open, so their lines wait.
async function demoStore() {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await setupSite(store, jira, NOW);
  assert.ok(r.ok);
  for (const k of r.created) await onIssueCreatedFor(store, jira, k, 'app-user', NOW);
  return store;
}

const blue = VENDORS.find((x) => x.id === 'V-BLUE')!.verifiedIban;
const acmeFraud = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req.newIban;
const unknown = makeIban('LT', '9999900000000123');

test('the sample SEPA file: the clean file keeps the 2 PAY lines, with NbOfTxs updated, and checks as all PAY', async () => {
  const store = await demoStore();
  const check = await checkPaymentFile(store, samplePaymentFile('pain.001'), 't');
  assert.deepEqual(check.summary, { PAY: 2, HOLD: 2, BLOCK: 1, ESCALATE: 0 });
  assert.ok(check.clean);
  assert.equal(check.clean.payments, 2);
  const out = check.clean.text;
  assert.match(out, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">/);
  assert.match(out, /<GrpHdr><MsgId>DEMO-RUN<\/MsgId><NbOfTxs>2<\/NbOfTxs><\/GrpHdr>/);
  assert.equal(out.match(/<CdtTrfTxInf>/g)?.length, 2);
  // What the bank gets is exactly what the gate cleared: checked again, every line is PAY.
  const again = await checkPaymentFile(store, out, 't');
  assert.equal(again.ok, true);
  assert.equal(again.clean, undefined);
  const paid = check.rows.filter((r) => r.decision === 'PAY').map((r) => [r.supplier, r.amount, r.account]);
  assert.deepEqual(again.rows.map((r) => [r.supplier, r.amount, r.account]), paid);
});

test('the sample CSV: the same header and separator, and only the PAY rows, unchanged', async () => {
  const store = await demoStore();
  const csv = samplePaymentFile('csv');
  const check = await checkPaymentFile(store, csv, 't');
  const rows = check.clean!.text.trimEnd().split('\n');
  assert.equal(rows[0], 'name;iban;amount;currency');
  assert.equal(rows.length, 1 + check.summary.PAY);
  for (const r of rows.slice(1)) assert.ok(csv.split('\n').includes(r), r);
  assert.equal((await checkPaymentFile(store, check.clean!.text, 't')).ok, true);
});

for (const p of ['', 'p:']) {
  test(`pain.001${p ? ' with a namespace prefix' : ''}: every block's NbOfTxs and CtrlSum, an emptied block removed, a decoy in a comment ignored`, async () => {
    const store = await demoStore();
    const t = (name: string, inner: string) => `<${p}${name}>${inner}</${p}${name}>`;
    const tx = (iban: string, amount: string) => '      ' + t('CdtTrfTxInf', t('Amt', `<${p}InstdAmt Ccy="EUR">${amount}</${p}InstdAmt>`) + t('CdtrAcct', t('Id', t('IBAN', iban))));
    const block = (id: string, n: number, sum: string, txs: string[]) => [`    <${p}PmtInf>`, `      ${t('PmtInfId', id)}${t('NbOfTxs', String(n))}${t('CtrlSum', sum)}`, ...txs, `    </${p}PmtInf>`];
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<${p}Document xmlns${p ? `:${p.slice(0, -1)}` : ''}="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03">`,
      `  <${p}CstmrCdtTrfInitn>`,
      `    ${t('GrpHdr', t('MsgId', 'M-1') + t('NbOfTxs', '4') + t('CtrlSum', '4600.50'))}`,
      // A bank ignores comments, and so does the check: the decoy must not shift which lines are kept.
      `    <!-- ${t('CdtTrfTxInf', t('Amt', `<${p}InstdAmt Ccy="EUR">1.00</${p}InstdAmt>`) + t('CdtrAcct', t('Id', t('IBAN', blue))))} -->`,
      ...block('P-1', 2, '1100.25', [tx(blue, '1000.25'), tx(unknown, '100.00')]),
      ...block('P-2', 1, '3000.00', [tx(acmeFraud, '3000.00')]),
      ...block('P-3', 1, '500.25', [tx(blue, '500.25')]),
      `  </${p}CstmrCdtTrfInitn>`,
      `</${p}Document>`,
    ].join('\r\n');
    const check = await checkPaymentFile(store, xml, 't');
    assert.deepEqual(check.rows.map((r) => r.decision === 'PAY'), [true, false, false, true]);
    const out = check.clean!.text;
    assert.ok(out.startsWith('<?xml version="1.0" encoding="UTF-8"?>\r\n'));
    assert.doesNotMatch(out, /<!--|P-2/, 'no comment, no emptied block');
    assert.ok(out.includes(t('GrpHdr', t('MsgId', 'M-1') + t('NbOfTxs', '2') + t('CtrlSum', '1500.50'))));
    assert.ok(out.includes(t('PmtInfId', 'P-1') + t('NbOfTxs', '1') + t('CtrlSum', '1000.25')));
    assert.ok(out.includes(t('PmtInfId', 'P-3') + t('NbOfTxs', '1') + t('CtrlSum', '500.25')));
    const again = await checkPaymentFile(store, out, 't');
    assert.equal(again.ok, true);
    assert.deepEqual(again.rows.map((r) => r.amount), [1000.25, 500.25]);
  });
}

test('no clean file when every line can be paid, or when none can', async () => {
  const store = await demoStore();
  const all = await checkPaymentFile(store, `iban;amount\n${blue};100\n${blue};200`, 't');
  assert.equal(all.ok, true);
  assert.equal(all.clean, undefined);
  const none = await checkPaymentFile(store, `iban;amount\n${unknown};100\n${acmeFraud};200`, 't');
  assert.equal(none.ok, false);
  assert.equal(none.clean, undefined);
});

test('CSV: an unreadable line stays out, quoted cells keep their quotes, CRLF line breaks are kept', async () => {
  const store = await demoStore();
  const csv = ['name,iban,amount,currency', `"Bluewave, Ltd",${blue},"1,250.00",EUR`, `X,${blue},1.250,EUR`, `Y,${unknown},10,EUR`].join('\r\n');
  const check = await checkPaymentFile(store, csv, 't');
  assert.equal(check.rejected.length, 1, '1.250 could be read two ways');
  assert.equal(check.clean!.text, `name,iban,amount,currency\r\n"Bluewave, Ltd",${blue},"1,250.00",EUR\r\n`);
  assert.equal(check.clean!.payments, 1);
});
