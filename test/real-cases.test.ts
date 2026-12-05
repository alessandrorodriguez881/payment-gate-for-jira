// Three public cases from Spain that the README cites (5-dec), replayed with the demo's invented
// suppliers and accounts: the same move as in the news, never the real companies, people or accounts.
// Each test says what the gate answers at every point a payer would have asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import { reportChange, runFromFile, validateIssue } from '../src/forge/site.ts';
import { canPayInput, canPayTool, checkPaymentFile, NO_SUPPLIER, recordStep, setupDemo } from '../src/forge/handlers.ts';
import { VENDORS } from '../src/core/demo-data.ts';
import { makeIban } from '../src/core/iban.ts';

const NOW = '2026-12-07T09:00:00Z';
const v = (id: string) => VENDORS.find((x) => x.id === id)!;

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

/** The demo's five invented suppliers and their payments, with no change open yet. */
async function freshSite() {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  return { store, jira: new FakeJira() };
}

/** A payment file as an ERP would send it (CSV), one line per payment. */
const paymentFile = (rows: { id?: string; name: string; iban: string; amount: number }[]) =>
  ['supplier id;name;iban;amount;currency', ...rows.map((r) => `${r.id ?? ''};${r.name};${r.iban};${r.amount.toFixed(2)};EUR`)].join('\n');

const agentAsks = (store: MemoryStore, vendorId: string, iban: string, amount: number, now = NOW) =>
  canPayTool(store, canPayInput({ vendorId, iban, amount }), 'claude-ap-agent', now);

const CALL_BACK = 'Call-back to the phone number on file';

test('Real case 1 (Copate, Tarragona, 2019-20): a forged bank certificate ticks no step, every payment waits for the call-back however long it takes, and the second try is held too', async () => {
  const { store, jira } = await freshSite();
  const acme = v('V-ACME');
  const fraud = makeIban('ES', '99997777000000000071');
  // The news does not say which address the request came from: the replay takes the hardest case,
  // the supplier's own domain. In 2019 banks did not check the account holder's name yet.
  const form = {
    vendorId: 'V-ACME', newIban: fraud, senderEmail: 'accounts@acme-supplies.example', vopResult: 'not_available' as const,
    message: 'We have moved to a new bank. Attached is the certificate from our bank confirming that the new account belongs to us. Please use it for all future payments.',
  };
  const r = await reportChange(store, jira, form, 'ap-clerk', NOW);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.state, 'ON_HOLD');
  assert.ok(r.missing.includes(CALL_BACK), r.missing.join(' | '));

  // The payer's next payment file: the new account and the old one both wait. No words and no
  // document in the request tick the call-back.
  const next = await checkPaymentFile(store, paymentFile([
    { id: 'V-ACME', name: 'Acme Supplies S.L.', iban: fraud, amount: 100_000 },
    { id: 'V-ACME', name: 'Acme Supplies S.L.', iban: acme.verifiedIban, amount: 48_250 },
  ]), 'ap-clerk');
  assert.deepEqual(next.rows.map((x) => x.decision), ['HOLD', 'HOLD']);
  // Copate paid for four months before the real supplier complained. A hold does not expire.
  assert.equal((await agentAsks(store, 'V-ACME', fraud, 20_000, '2027-04-07T09:00:00Z')).decision, 'HOLD');

  // The call-back goes to the number on file, and the real supplier never asked for a change.
  const call = await recordStep(store, 'V-ACME', { kind: 'callback', phoneUsed: acme.phoneOnFile, confirmed: false }, 'treasury', NOW);
  assert.equal(call.ok && call.status.state, 'REJECTED');
  const after = await checkPaymentFile(store, paymentFile([
    { id: 'V-ACME', name: 'Acme Supplies S.L.', iban: fraud, amount: 100_000 },
    { id: 'V-ACME', name: 'Acme Supplies S.L.', iban: acme.verifiedIban, amount: 48_250 },
  ]), 'ap-clerk');
  assert.deepEqual(after.rows.map((x) => x.decision), ['BLOCK', 'PAY'], 'the fraud account is blocked; the real supplier is paid again');

  // When Copate started confirming accounts, the fraudster asked for another change from the same address.
  const second = makeIban('ES', '99997777000000000072');
  const again = await reportChange(store, jira, { ...form, newIban: second, message: 'Please use this account for all future payments.' }, 'ap-clerk', NOW);
  assert.ok(again.ok);
  if (!again.ok) return;
  assert.equal(again.state, 'ON_HOLD');
  assert.equal((await agentAsks(store, 'V-ACME', second, 20_000)).decision, 'HOLD');
  assert.equal((await agentAsks(store, 'V-ACME', fraud, 20_000)).decision, 'BLOCK', 'the first fraud account stays blocked');
});

test('Real case 2 (Guardia Civil, five companies, 2026): an address that imitates the supplier\'s and a forged ownership certificate: elevated, three steps missing, and the call-back ends it', async () => {
  const { store, jira } = await freshSite();
  const luma = v('V-LUMA');   // lumaprint.example on file
  const mule = makeIban('ES', '99998888000000000081');
  const r = await reportChange(store, jira, {
    vendorId: 'V-LUMA', newIban: mule, senderEmail: 'billing@lurnaprint.example',   // "rn" passing for "m"
    message: 'Our IBAN has changed. Please find attached the bank certificate of ownership of the new account.',
    vopResult: 'not_available',
  }, 'ap-clerk', NOW);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.risk, 'elevated');
  assert.ok(r.signals.some((e) => /looks like lumaprint\.example but is not it/.test(e)), r.signals.join(' | '));
  assert.deepEqual(r.missing, [CALL_BACK, 'Confirmation from a colleague who works with this supplier', '2 more approval(s) from different people']);
  assert.equal((await agentAsks(store, 'V-LUMA', mule, 3_150)).decision, 'HOLD');

  const call = await recordStep(store, 'V-LUMA', { kind: 'callback', phoneUsed: luma.phoneOnFile, confirmed: false }, 'treasury', NOW);
  assert.equal(call.ok && call.status.state, 'REJECTED');
  assert.equal((await agentAsks(store, 'V-LUMA', mule, 3_150)).decision, 'BLOCK');
  assert.equal((await agentAsks(store, 'V-LUMA', luma.verifiedIban, 3_150)).decision, 'PAY');
});

test('Real case 3 (Albacete, 2026): no change was ever reported, the invoice just carried another account: the file line is BLOCK, the payment run cannot be released, and an AI agent gets BLOCK too', async () => {
  const { store, jira } = await freshSite();
  const blue = v('V-BLUE');
  const onInvoice = makeIban('ES', '99996666000000000061');
  const invoice = { id: 'V-BLUE', name: 'Bluewave Cloud Ltd', iban: onInvoice, amount: 47_190 };   // the real invoice's amount

  const check = await checkPaymentFile(store, paymentFile([invoice]), 'ap-clerk');
  assert.equal(check.ok, false);
  assert.equal(check.rows[0].decision, 'BLOCK');
  assert.match(check.rows[0].reason, /not the verified account on file/);
  // A file without supplier ids (a bank portal, a SEPA file) is matched by the account: nobody has it.
  const byAccount = await checkPaymentFile(store, paymentFile([{ ...invoice, id: '' }]), 'ap-clerk');
  assert.equal(byAccount.rows[0].decision, 'BLOCK');
  assert.equal(byAccount.rows[0].reason, NO_SUPPLIER);

  const run = await runFromFile(store, jira, paymentFile([invoice]), 'ap-clerk', NOW);
  assert.ok(run.ok);
  if (!run.ok) return;
  const release = await validateIssue(store, jira, run.issueKey, 'treasury');
  assert.equal(release.result, false);
  assert.match(String((release as { errorMessage?: string }).errorMessage), /Bluewave Cloud Ltd \(demo\) \[V-BLUE\] BLOCK/);

  assert.equal((await canPayTool(store, canPayInput({ vendorId: 'V-BLUE', iban: onInvoice, amount: 47_190, invoice: 'INV-2026-0042' }), 'claude-ap-agent', NOW)).decision, 'BLOCK');
  // The same invoice to the account on file goes through as usual.
  const right = await checkPaymentFile(store, paymentFile([{ ...invoice, iban: blue.verifiedIban }]), 'ap-clerk');
  assert.deepEqual(right.rows.map((x) => x.decision), ['PAY']);
});

test('After the fact (Copate, Albacete): a payment that went around the gate shows up in the next morning\'s check of the bank\'s list of payments sent', async () => {
  // The gate is not connected to the ERP or the bank, so a payment made without asking it is not
  // stopped. Checking the bank's export of the payments sent, with the same "Check a payment file",
  // shows every line that is not PAY: a payment that should not have gone out.
  const { store, jira } = await freshSite();
  const held = await reportChange(store, jira, {
    vendorId: 'V-ORBI', newIban: makeIban('FR', '99990' + '07770' + '00000000777' + '77'), senderEmail: 'billing@orbis-facility.example',
    message: 'Please update our bank details for future payments.', vopResult: 'match',
  }, 'ap-clerk', NOW);
  assert.ok(held.ok && held.state === 'ON_HOLD');

  const changedInErp = makeIban('ES', '99997777000000000071');   // Copate: the account changed straight in the ERP
  const paidByHand = makeIban('ES', '99996666000000000061');     // Albacete: the invoice's account, paid by hand
  // As a Spanish bank exports it: its own columns, Spanish amounts, no supplier ids.
  const sent = [
    'Fecha;Beneficiario;IBAN;Importe;Divisa;Concepto;Estado',
    `08/12/2026;Acme Supplies S.L.;${changedInErp};100.000,00;EUR;Factura 2026-117;Ejecutada`,
    `08/12/2026;Bluewave Cloud Ltd;${paidByHand};47.190,00;EUR;Factura INV-2026-0042;Ejecutada`,
    `08/12/2026;Luma Print S.r.l.;${v('V-LUMA').verifiedIban};3.150,00;EUR;Factura LP-2291;Ejecutada`,
    `08/12/2026;Orbis Facility Services;${v('V-ORBI').verifiedIban};22.000,00;EUR;Factura OR-88;Ejecutada`,
  ].join('\n');
  const check = await checkPaymentFile(store, sent, 'ap-clerk');
  assert.deepEqual(check.rejected, []);
  assert.deepEqual(check.rows.map((r) => r.decision), ['BLOCK', 'BLOCK', 'PAY', 'HOLD']);
  assert.deepEqual(check.rows.slice(0, 2).map((r) => r.reason), [NO_SUPPLIER, NO_SUPPLIER]);
  assert.match(check.rows[0].supplier, /Acme Supplies S\.L\. \(name in the file\)/);
  assert.match(check.rows[3].reason, /frozen while a bank-detail change is being verified/, 'paid while its change was still being verified');
  assert.deepEqual(check.summary, { PAY: 1, HOLD: 1, BLOCK: 2, ESCALATE: 0 });
});
