// The demo story, end to end, through the Forge handlers with an in-memory store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import { canPayTool, explainHold, listHeld, onChangeRequest, recordStep, setupDemo, validateRun } from '../src/forge/handlers.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';

const NOW = '2026-12-07T09:00:00Z';
const cr = (id: string) => CHANGE_REQUESTS.find((c) => c.req.id === id)!.req;
const acme = VENDORS.find((v) => v.id === 'V-ACME')!;
const nord = VENDORS.find((v) => v.id === 'V-NORD')!;

test('scene 1-2: the look-alike request puts Acme on hold and the AI agent cannot pay', async () => {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  const r = await onChangeRequest(s, 'AP-101', cr('CR-1'), 'ap-clerk', NOW);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.risk, 'elevated');

  const toNew = await canPayTool(s, { vendorId: 'V-ACME', iban: cr('CR-1').newIban, amount: 48_250 }, 'claude-ap-agent');
  assert.equal(toNew.decision, 'HOLD');
  assert.match(toNew.text, /AP-POL-07/);
  const toOld = await canPayTool(s, { vendorId: 'V-ACME', iban: acme.verifiedIban, amount: 48_250 }, 'claude-ap-agent');
  assert.equal(toOld.decision, 'HOLD');

  const run = await validateRun(s, [
    { vendorId: 'V-ACME', iban: acme.verifiedIban, amount: 48_250 },
    { vendorId: 'V-NORD', iban: nord.verifiedIban, amount: 6_400 },
  ], 'treasury-lead');
  assert.equal(run.result, false);
  assert.match(run.errorMessage!, /: Acme Supplies[^;]* \[V-ACME\] HOLD \(Payments to this supplier are frozen while a bank-detail change is being verified\)/, 'blocked lines by the supplier name, then its id');
  assert.ok(!run.errorMessage!.includes('.)'), 'no doubled full stop');
  assert.match(run.errorMessage!, /^Payment run blocked by the payment gate: [12] of 2 lines cannot be paid \([12] on hold\): /,
    'the count first: Jira\'s flag shows only the start of the message');

  const held = await listHeld(s);
  assert.deepEqual(held.map((h) => h.vendorId), ['V-ACME']);
  const why = await explainHold(s, 'V-ACME');
  assert.equal(why.found && why.onHold, true);
  if (why.found) assert.ok(why.signals.every((x) => x.rule.startsWith('AP-POL-07')));
});

test('scene 3: the requester cannot call back; the supplier denies on the real number; the account is blocked', async () => {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  await onChangeRequest(s, 'AP-101', cr('CR-1'), 'ap-clerk', NOW);

  const self = await recordStep(s, 'V-ACME', { kind: 'callback', phoneUsed: acme.phoneOnFile, confirmed: true }, 'ap-clerk', NOW);
  assert.equal(self.ok && self.status.state, 'ON_HOLD');

  const denied = await recordStep(s, 'V-ACME', { kind: 'callback', phoneUsed: acme.phoneOnFile, confirmed: false }, 'treasury', NOW);
  assert.equal(denied.ok && denied.status.state, 'REJECTED');

  const fraud = await canPayTool(s, { vendorId: 'V-ACME', iban: cr('CR-1').newIban, amount: 48_250 }, 'claude-ap-agent');
  assert.equal(fraud.decision, 'BLOCK');
  const real = await canPayTool(s, { vendorId: 'V-ACME', iban: acme.verifiedIban, amount: 48_250 }, 'claude-ap-agent');
  assert.equal(real.decision, 'ESCALATE', 'above the 25,000 demo mandate a person releases it');
  const run = await validateRun(s, [{ vendorId: 'V-ACME', iban: acme.verifiedIban, amount: 48_250 }], 'treasury-lead');
  assert.equal(run.result, true);
  assert.deepEqual(await listHeld(s), []);
});

test('a legit change goes through with one call-back and one approval, then pays', async () => {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  const r = await onChangeRequest(s, 'AP-102', cr('CR-3'), 'ap-clerk', NOW);
  assert.equal(r.ok && r.risk, 'standard');
  await recordStep(s, 'V-NORD', { kind: 'callback', phoneUsed: nord.phoneOnFile, confirmed: true }, 'treasury', NOW);
  const done = await recordStep(s, 'V-NORD', { kind: 'approve' }, 'controller', NOW);
  assert.equal(done.ok && done.status.state, 'VERIFIED');
  const pay = await canPayTool(s, { vendorId: 'V-NORD', iban: cr('CR-3').newIban, amount: 6_400 }, 'claude-ap-agent');
  assert.equal(pay.decision, 'PAY');
  const old = await canPayTool(s, { vendorId: 'V-NORD', iban: nord.verifiedIban, amount: 6_400 }, 'claude-ap-agent');
  assert.equal(old.decision, 'BLOCK');
});

test('each step is tied to the exact change: another account after the approvals is a new change, with no step done (14-dec)', async () => {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  await onChangeRequest(s, 'AP-102', cr('CR-3'), 'ap-clerk', NOW);
  await recordStep(s, 'V-NORD', { kind: 'callback', phoneUsed: nord.phoneOnFile, confirmed: true }, 'treasury', NOW);
  const done = await recordStep(s, 'V-NORD', { kind: 'approve' }, 'controller', NOW);
  assert.equal(done.ok && done.status.state, 'VERIFIED');
  // The approvals cleared that account, and only that one.
  const other = 'GB75DEMO20201555555555'; // a made-up bank code (DEMO), valid check digits
  assert.equal((await canPayTool(s, { vendorId: 'V-NORD', iban: cr('CR-3').newIban, amount: 6_400 }, 'agent-a')).decision, 'PAY');
  assert.equal((await canPayTool(s, { vendorId: 'V-NORD', iban: other, amount: 6_400 }, 'agent-a')).decision, 'BLOCK');
  // Someone asks for yet another account after the approvals: a new change, on hold, with nothing carried over.
  const again = await onChangeRequest(s, 'AP-110', { ...cr('CR-3'), id: 'CR-10', newIban: other }, 'ap-clerk', NOW);
  assert.equal(again.ok && again.status.state, 'ON_HOLD');
  const rec = (await s.getVendor('V-NORD'))!;
  assert.equal(rec.pending?.issueKey, 'AP-110');
  assert.equal(rec.pending?.verification.callback, undefined);
  assert.deepEqual(rec.pending?.verification.approvals, []);
  assert.equal((await canPayTool(s, { vendorId: 'V-NORD', iban: other, amount: 6_400 }, 'agent-a')).decision, 'HOLD');
  assert.equal((await canPayTool(s, { vendorId: 'V-NORD', iban: cr('CR-3').newIban, amount: 6_400 }, 'agent-a')).decision, 'HOLD');
});

test('an elevated change needs the colleague who works with the supplier, not anyone', async () => {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  await onChangeRequest(s, 'AP-103', cr('CR-2'), 'ap-clerk', NOW);
  const orbi = VENDORS.find((v) => v.id === 'V-ORBI')!;
  await recordStep(s, 'V-ORBI', { kind: 'callback', phoneUsed: orbi.phoneOnFile, confirmed: true }, 'treasury', NOW);
  await recordStep(s, 'V-ORBI', { kind: 'owner', expected: true }, 'random-colleague', NOW);
  await recordStep(s, 'V-ORBI', { kind: 'approve' }, 'controller', NOW);
  const st = await recordStep(s, 'V-ORBI', { kind: 'approve' }, 'cfo', NOW);
  assert.equal(st.ok && st.status.state, 'ON_HOLD');
  if (st.ok && st.status.state === 'ON_HOLD') assert.match(st.status.violations.join(' '), /works with this supplier/);
  const fixed = await recordStep(s, 'V-ORBI', { kind: 'owner', expected: false }, 'owner-v-orbi', NOW);
  assert.equal(fixed.ok && fixed.status.state, 'REJECTED');
});

test('mandate is per day: two payments of 20,000 cannot pass a 25,000 mandate, and the next day starts again', async () => {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  const day1 = '2026-12-07T09:00:00Z';
  const first = await canPayTool(s, { vendorId: 'V-NORD', iban: nord.verifiedIban, amount: 20_000 }, 'agent-a', day1);
  assert.equal(first.decision, 'PAY');
  const second = await canPayTool(s, { vendorId: 'V-NORD', iban: nord.verifiedIban, amount: 20_000 }, 'agent-a', '2026-12-07T15:00:00Z');
  assert.equal(second.decision, 'ESCALATE');
  assert.match(second.reasons[0], /already cleared 20,000 today/);
  // Another agent has its own day; an ESCALATE does not use up the mandate.
  const other = await canPayTool(s, { vendorId: 'V-NORD', iban: nord.verifiedIban, amount: 5_000 }, 'agent-b', day1);
  assert.equal(other.decision, 'PAY');
  const small = await canPayTool(s, { vendorId: 'V-NORD', iban: nord.verifiedIban, amount: 5_000 }, 'agent-a', day1);
  assert.equal(small.decision, 'PAY');
  const next = await canPayTool(s, { vendorId: 'V-NORD', iban: nord.verifiedIban, amount: 20_000 }, 'agent-a', '2026-12-08T09:00:00Z');
  assert.equal(next.decision, 'PAY');
  // "Set up demo" starts the day again, so a demo can be shown twice.
  await setupDemo(s, NOW);
  const again = await canPayTool(s, { vendorId: 'V-NORD', iban: nord.verifiedIban, amount: 20_000 }, 'agent-a', '2026-12-08T10:00:00Z');
  assert.equal(again.decision, 'PAY');
});

test('a second bank-detail change does not wipe the open one: logged, not applied, supplier stays on hold', async () => {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  await onChangeRequest(s, 'AP-101', cr('CR-1'), 'ap-clerk', NOW);
  await recordStep(s, 'V-ACME', { kind: 'callback', phoneUsed: acme.phoneOnFile, confirmed: true }, 'treasury-1', NOW);
  const second = await onChangeRequest(s, 'AP-109', { ...cr('CR-1'), id: 'CR-9', newIban: 'GB62DEMO00000012345678' }, 'ap-clerk', NOW);
  assert.equal(second.ok, false);
  if (!second.ok) assert.match(second.message, /already has an open bank-detail change \(AP-101\)/);
  const rec = (await s.getVendor('V-ACME'))!;
  assert.equal(rec.pending?.issueKey, 'AP-101');
  assert.equal(rec.pending?.verification.callback?.by, 'treasury-1');
  assert.match(rec.history.at(-1)!.event, /AP-109 .* NOT applied/);
  // The same event sent twice keeps the steps already done.
  const repeat = await onChangeRequest(s, 'AP-101', cr('CR-1'), 'ap-clerk', NOW);
  assert.equal(repeat.ok, true);
  assert.equal((await s.getVendor('V-ACME'))!.pending?.verification.callback?.by, 'treasury-1');
});

async function demoStore() {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  const r = await onChangeRequest(s, 'AP-101', cr('CR-1'), 'ap-clerk', NOW);
  assert.equal(r.ok, true);
  return s;
}

test('agents name the supplier as people do: ID, name or a made-up ID; account and amount may be left out (Rovo, 24-nov)', async () => {
  const store = await demoStore();
  // What Rovo sent on the dev site for "Can we pay Acme Supplies today?": a made-up ID, IBAN and amount.
  const asSent = await canPayTool(store, { vendorId: 'V-ACME-SUPPLIES', iban: 'ES1234567890123456789012', amount: 1000 }, 'rovo', NOW);
  assert.equal(asSent.decision, 'HOLD', 'Acme is on hold, whatever account is asked');
  assert.match(asSent.text, /Acme Supplies/);
  for (const vendorId of ['Acme Supplies', 'acme', 'V-ACME', 'v-acme', 'Acme Supplies S.L.']) {
    assert.equal((await canPayTool(store, { vendorId }, 'rovo', NOW)).decision, 'HOLD', vendorId);
  }
  const blue = await canPayTool(store, { vendorId: 'Bluewave' }, 'rovo', NOW);
  assert.equal(blue.decision, 'BLOCK', 'a payable supplier without an account is never PAY');
  assert.match(blue.reasons[0], /No account was given/);
  assert.ok(!blue.text.includes('()'), 'no empty brackets when no account was given');
  assert.equal((await canPayTool(store, { vendorId: 'xyz' }, 'rovo', NOW)).decision, 'BLOCK');
  assert.equal((await canPayTool(store, { vendorId: '' }, 'rovo', NOW)).decision, 'BLOCK');
  assert.equal((await explainHold(store, 'Acme Supplies')).found, true);
  assert.equal((await explainHold(store, 'nobody')).found, false);
});

test('a name that fits several suppliers is never guessed between', async () => {
  const store = await demoStore();
  const a = (await store.getVendor('V-ACME'))!;
  await store.putVendor({ ...a, vendor: { ...a.vendor, id: 'V-ACME2', name: 'Acme Supplies Portugal Lda' }, pending: undefined, history: [] });
  const r = await canPayTool(store, { vendorId: 'Acme', iban: a.vendor.verifiedIban, amount: 10 }, 'rovo', NOW);
  assert.equal(r.decision, 'BLOCK');
  assert.match(r.reasons[0], /Several suppliers match.*V-ACME\].*V-ACME2\]/);
  // The exact full name (legal form aside) is not ambiguous: it is Acme, which is on hold.
  assert.equal((await canPayTool(store, { vendorId: 'Acme Supplies', iban: a.vendor.verifiedIban, amount: 10 }, 'rovo', NOW)).decision, 'HOLD');
  assert.equal((await canPayTool(store, { vendorId: 'V-ACME2', iban: a.vendor.verifiedIban, amount: 10 }, 'rovo', NOW)).decision, 'PAY');
});

test('fresh-eyes review (24-nov): short or generic words match nobody, close names find the right supplier, an ID-like code never wins silently', async () => {
  const store = await demoStore();
  for (const q of ['ltd', 'gmbh', 'sup', 'ice', 'nor', 'log', 'demo', 'S.r.l.']) {
    const d = await canPayTool(store, { vendorId: q }, 'rovo', NOW);
    assert.equal(d.decision, 'BLOCK', q);
    assert.match(d.reasons[0], /No supplier in the supplier master clearly matches/, q);
    const why = await explainHold(store, q);
    assert.equal(why.found, false, q);
  }
  // Acme is on hold: asked in any of these ways, the answer is HOLD.
  for (const q of ['Acme Supplies Ltd', 'V_ACME', 'VACME', 'V\u2010ACME', 'acme supplies s.l.', 'Acmé Supplies']) {
    assert.equal((await canPayTool(store, { vendorId: q }, 'rovo', NOW)).decision, 'HOLD', q);
  }
  assert.equal((await canPayTool(store, { vendorId: 'Nordlicht GmbH', iban: nord.verifiedIban, amount: 10 }, 'rovo', NOW)).decision, 'PAY');
  // An imported supplier whose short ID is another supplier's name: "Luma" is ambiguous, never a silent pick.
  const luma = (await store.getVendor('V-LUMA'))!;
  await store.putVendor({ ...luma, vendor: { ...luma.vendor, id: 'LUMA', name: 'Nord Holding' }, pending: undefined, history: [] });
  const amb = await canPayTool(store, { vendorId: 'Luma' }, 'rovo', NOW);
  assert.equal(amb.decision, 'BLOCK');
  assert.match(amb.reasons[0], /Several suppliers match/);
  assert.equal((await explainHold(store, 'Luma')).found, false);
  // The exact ID still wins, and an exact full name beats a longer name that contains it.
  assert.equal((await canPayTool(store, { vendorId: 'LUMA', iban: luma.vendor.verifiedIban, amount: 10 }, 'rovo', NOW)).decision, 'PAY');
  const blue = (await store.getVendor('V-BLUE'))!;
  await store.putVendor({ ...blue, vendor: { ...blue.vendor, id: 'V-BLUE-IE', name: 'Bluewave Cloud Ltd Ireland Branch' }, pending: undefined, history: [] });
  assert.equal((await canPayTool(store, { vendorId: 'Bluewave Cloud Ltd (demo)', iban: blue.vendor.verifiedIban, amount: 10 }, 'rovo', NOW)).decision, 'PAY');
  // Nothing huge is echoed back.
  const long = await canPayTool(store, { vendorId: 'x'.repeat(200_000) }, 'rovo', NOW);
  assert.ok(long.text.length < 400);
});

test('fresh-eyes review (24-nov): the daily mandate counts across name and ID lookups, and odd amounts are never PAY', async () => {
  const store = await demoStore();
  const blue = VENDORS.find((v) => v.id === 'V-BLUE')!;
  assert.equal((await canPayTool(store, { vendorId: 'Bluewave', iban: blue.verifiedIban, amount: 20_000 }, 'agent-x', NOW)).decision, 'PAY');
  assert.equal((await canPayTool(store, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount: 10_000 }, 'agent-x', NOW)).decision, 'ESCALATE');
  // 1200.555 and 0.001 (18-dec): a payment file does not read them, so an agent's call does not either.
  for (const amount of [true, '0x10', [5], '1e3', '1.250', null, {}, 1200.555, 0.001, '1200.555', 1e-9, 100.000000001] as unknown[]) {
    const d = await canPayTool(store, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount: amount as number }, 'agent-y', NOW);
    assert.equal(d.decision, 'BLOCK', JSON.stringify(amount));
    assert.match(d.reasons[0], /greater than zero, with at most 2 decimals/);
  }
  assert.equal((await canPayTool(store, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount: 0.1 + 0.2 }, 'agent-z', NOW)).decision, 'PAY', '0.30000000000000004 is 0.30');
  // 18-dec review: a fixed margin made about 1 in 10 two-decimal amounts above 100 million "finer than a cent".
  const big = await canPayTool(store, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount: 289058989.28 }, 'agent-z', NOW);
  assert.equal(big.decision, 'ESCALATE', JSON.stringify(big));
  assert.ok(!big.reasons.some((r) => /at most 2 decimals/.test(r)), JSON.stringify(big.reasons));
  assert.equal((await canPayTool(store, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount: '12,900.50' as unknown as number }, 'agent-y', NOW)).decision, 'PAY');
  assert.equal(await store.getMandateUsed('agent-y', NOW.slice(0, 10)), 12_900.5, 'only the cleared payment was counted');
});
