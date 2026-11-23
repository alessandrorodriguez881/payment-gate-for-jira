// Fixes from the fresh-eyes review of 21-nov: each test is one way the gate could be fooled before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import { issueView, onIssueCreatedFor, reportChange, samplePaymentFile, setupSite, REQUEST_PROP } from '../src/forge/site.ts';
import { canPayTool, checkPaymentFile, importSuppliers, recordStep } from '../src/forge/handlers.ts';
import { panelModel } from '../src/forge/panel-model.ts';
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

async function demoSite() {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await setupSite(store, jira, NOW);
  assert.ok(r.ok);
  for (const k of r.created) await onIssueCreatedFor(store, jira, k, 'app-user', NOW);
  return { store, jira };
}

const v = (id: string) => VENDORS.find((x) => x.id === id)!;
const acmeFraud = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req.newIban;
const unknown = makeIban('LT', '9999900000000123');

const tx = (inner: string) => `<Document><CstmrCdtTrfInitn><PmtInf><CdtTrfTxInf>${inner}</CdtTrfTxInf></PmtInf></CstmrCdtTrfInitn></Document>`;
const real = (iban: string, amount = '90000.00') => `<Amt><InstdAmt Ccy="EUR">${amount}</InstdAmt></Amt><Cdtr><Nm>X</Nm></Cdtr><CdtrAcct><Id><IBAN>${iban}</IBAN></Id></CdtrAcct>`;

test('SEPA file: a decoy account hidden in a processing instruction or in CDATA is never the one checked', async () => {
  const { store } = await demoSite();
  const decoyPI = tx(`<?x <CdtrAcct><Id><IBAN>${v('V-BLUE').verifiedIban}</IBAN></Id></CdtrAcct> ?>${real(unknown)}`);
  const a = await checkPaymentFile(store, decoyPI, 't');
  assert.deepEqual(a.rows.map((r) => [r.decision, r.amount]), [['BLOCK', 90000]], 'the real (unknown) account is checked');
  assert.equal(a.ok, false);
  const decoyCdata = tx(`<Cdtr><Nm><![CDATA[<CdtrAcct><Id><IBAN>${v('V-BLUE').verifiedIban}</IBAN></Id></CdtrAcct>]]></Nm></Cdtr><Amt><InstdAmt Ccy="EUR">90000.00</InstdAmt></Amt><CdtrAcct><Id><IBAN>${unknown}</IBAN></Id></CdtrAcct>`);
  const b = await checkPaymentFile(store, decoyCdata, 't');
  assert.deepEqual(b.rows.map((r) => r.decision), ['BLOCK']);
  const decoyAmt = tx(`<?x <Amt><InstdAmt Ccy="EUR">1.00</InstdAmt></Amt> ?>${real(v('V-BLUE').verifiedIban, '90000.00')}`);
  assert.deepEqual((await checkPaymentFile(store, decoyAmt, 't')).rows.map((r) => r.amount), [90000]);
});

test('SEPA file: a transaction with two creditor accounts or two amounts is refused, not guessed', async () => {
  const { store } = await demoSite();
  const two = tx(`${real(v('V-BLUE').verifiedIban)}<CdtrAcct><Id><IBAN>${unknown}</IBAN></Id></CdtrAcct>`);
  const r = await checkPaymentFile(store, two, 't');
  assert.equal(r.rows.length, 0);
  assert.match(r.rejected[0].reason, /more than one creditor account/);
  const twoAmt = tx(`${real(v('V-BLUE').verifiedIban)}<Amt><InstdAmt Ccy="EUR">1.00</InstdAmt></Amt>`);
  assert.match((await checkPaymentFile(store, twoAmt, 't')).rejected[0].reason, /more than one amount/);
});

test('CSV payment file: a supplier id with characters Forge storage rejects is an unreadable line, not a crash', async () => {
  const { store } = await demoSite();
  const r = await checkPaymentFile(store, `supplier id;iban;amount\nACME/01;${v('V-BLUE').verifiedIban};100`, 't');
  assert.equal(r.rows.length, 0);
  assert.match(r.rejected[0].reason, /can only use letters, digits/);
});

test('import: a new supplier cannot take an account that is held, rejected as fraud or already another supplier\'s', async () => {
  const { store } = await demoSite();
  // Nordlicht's change is rejected: its new account becomes a rejected fraud account.
  await recordStep(store, 'V-NORD', { kind: 'callback', phoneUsed: v('V-NORD').phoneOnFile, confirmed: false }, 'treasurer-1', NOW);
  const nordRejected = (await store.getVendor('V-NORD'))!.rejectedIbans[0];
  const csv = [
    'id;name;country;email;iban;phone',
    `V-NEW1;Front One;LT;ap@front1.example;${acmeFraud};+370 600 00001`,
    `V-NEW2;Front Two;DE;ap@front2.example;${nordRejected};+49 30 0000 999`,
    `V-NEW3;Front Three;IE;ap@front3.example;${v('V-BLUE').verifiedIban};+353 1 000 0999`,
  ].join('\n');
  const r = await importSuppliers(store, csv, 'erp', NOW);
  assert.deepEqual(r.created, []);
  assert.match(r.rejected[0].reason, /unverified new account of Acme/);
  assert.match(r.rejected[1].reason, /rejected as suspected fraud for Nordlicht/);
  assert.match(r.rejected[2].reason, /already the account of another supplier/);
  // So the fraud account is still held in the sample file and to an agent.
  const file = await checkPaymentFile(store, samplePaymentFile('csv'), 't');
  assert.equal(file.rows.find((x) => x.vendorId === 'V-ACME')?.decision, 'HOLD');
  assert.equal((await canPayTool(store, { vendorId: 'V-NEW1', iban: acmeFraud, amount: 100 }, 'agent-a')).decision, 'BLOCK');
});

test('a change back to an account rejected as fraud is high risk; once separate people verify it, it can be paid', async () => {
  const { store } = await demoSite();
  await recordStep(store, 'V-NORD', { kind: 'callback', phoneUsed: v('V-NORD').phoneOnFile, confirmed: false }, 'treasurer-1', NOW);
  const rejected = (await store.getVendor('V-NORD'))!.rejectedIbans[0];
  const jira = new FakeJira();
  const r = await reportChange(store, jira, { vendorId: 'V-NORD', newIban: rejected, senderEmail: 'buchhaltung@nordlicht-logistik.example', message: 'Please use the new account again.' }, 'clerk-1', NOW);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.risk, 'elevated');
  assert.match(r.signals[0], /already rejected as suspected fraud/);
  await recordStep(store, 'V-NORD', { kind: 'callback', phoneUsed: v('V-NORD').phoneOnFile, confirmed: true }, 'treasurer-1', NOW);
  await recordStep(store, 'V-NORD', { kind: 'owner', expected: true }, 'owner-v-nord', NOW);
  await recordStep(store, 'V-NORD', { kind: 'approve' }, 'controller-1', NOW);
  const done = await recordStep(store, 'V-NORD', { kind: 'approve' }, 'cfo-1', NOW);
  assert.equal(done.ok && done.status.state, 'VERIFIED');
  assert.equal((await canPayTool(store, { vendorId: 'V-NORD', iban: rejected, amount: 100 }, 'agent-b')).decision, 'PAY');
});

test('an imported supplier (no colleague list) can finish an elevated change: the panel offers the confirmation to a third person', async () => {
  const { store } = await demoSite();
  const iban = makeIban('ES', '99990005550000000055');
  await importSuppliers(store, `id;name;country;email;iban;phone\nS-100;Real Supplier S.L.;ES;ap@real.example;${iban};+34 910 000 555`, 'erp', NOW);
  const r = await reportChange(store, new FakeJira(), { vendorId: 'S-100', newIban: makeIban('LT', '9999900000000777'), senderEmail: 'ap@rea1.example', message: 'Urgent: new bank today.' }, 'clerk-1', NOW);
  assert.ok(r.ok && r.risk === 'elevated');
  await recordStep(store, 'S-100', { kind: 'callback', phoneUsed: '+34 910 000 555', confirmed: true }, 'treasurer-1', NOW);
  const m = panelModel(await store.getVendor('S-100'), 'colleague-1');
  assert.ok(m.actions.some((a) => a.step.kind === 'owner'), 'the confirmation is offered');
  assert.ok(!panelModel(await store.getVendor('S-100'), 'clerk-1').actions.some((a) => a.step.kind === 'owner'), 'but not to the requester');
  await recordStep(store, 'S-100', { kind: 'owner', expected: true }, 'colleague-1', NOW);
  await recordStep(store, 'S-100', { kind: 'approve' }, 'controller-1', NOW);
  const done = await recordStep(store, 'S-100', { kind: 'approve' }, 'cfo-1', NOW);
  assert.equal(done.ok && done.status.state, 'VERIFIED');
});

test('a second request issue shows the open change but offers no buttons that would be refused', async () => {
  const { store, jira } = await demoSite();
  const open = (await store.getVendor('V-ACME'))!.pending!.issueKey;
  const key = await jira.createIssue({ project: await jira.findProject(), properties: [{ key: REQUEST_PROP, value: { id: 'REQ-2', receivedAt: NOW, vendorId: 'V-ACME', newIban: makeIban('ES', '99990001110000000099'), senderEmail: 'a@acme-supplies.example', message: 'x' } }] } as never);
  await onIssueCreatedFor(store, jira, key, 'clerk-2', NOW);
  const view = await issueView(store, jira, key, 'treasurer-1');
  assert.equal(view.kind, 'change');
  if (view.kind !== 'change') return;
  assert.deepEqual(view.model.actions, []);
  assert.ok(view.model.steps.every((s) => !s.youCan));
  assert.match(view.model.headline.subtitle, new RegExp(`not the open change: ${open} is`));
});

test('the agent\'s daily mandate holds under parallel calls: three payments of 20,000 at once against 25,000, only one passes', async () => {
  const { store } = await demoSite();
  const iban = v('V-BLUE').verifiedIban;
  const answers = await Promise.all([1, 2, 3].map(() => canPayTool(store, { vendorId: 'V-BLUE', iban, amount: 20_000 }, 'agent-p')));
  assert.deepEqual(answers.map((a) => a.decision).sort(), ['ESCALATE', 'ESCALATE', 'PAY']);
  assert.equal(await store.getMandateUsed('agent-p', new Date().toISOString().slice(0, 10)), 20_000);
});
