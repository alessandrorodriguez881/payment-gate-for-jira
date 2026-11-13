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
  assert.match(run.errorMessage!, /V-ACME HOLD/);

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
