// The issue panel only offers each person the steps the gate would accept from them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import { onChangeRequest, recordStep, setupDemo } from '../src/forge/handlers.ts';
import { panelModel, who } from '../src/forge/panel-model.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';

const NOW = '2026-12-07T09:00:00Z';
const cr = (id: string) => CHANGE_REQUESTS.find((c) => c.req.id === id)!.req;
const acme = VENDORS.find((v) => v.id === 'V-ACME')!;

async function heldAcme() {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  await onChangeRequest(s, 'AP-101', cr('CR-1'), 'ap-clerk', NOW);
  return s;
}

test('held supplier: red headline, high signals first, every signal with its rule', async () => {
  const s = await heldAcme();
  const m = panelModel(await s.getVendor('V-ACME'), 'treasury');
  assert.equal(m.headline.tone, 'danger');
  assert.match(m.headline.title, /ON HOLD/);
  assert.ok(!m.headline.subtitle.includes(cr('CR-1').newIban), 'the full new IBAN is never shown');
  const sev = m.signals.map((x) => x.severity);
  assert.deepEqual(sev, [...sev].sort((a, b) => ['high', 'medium', 'low'].indexOf(a) - ['high', 'medium', 'low'].indexOf(b)));
  assert.ok(m.signals.every((x) => /^§\d/.test(x.rule)));
  assert.equal(m.phoneOnFile, acme.phoneOnFile);
  assert.ok(!m.steps[0].label.includes('7700'), 'the phone number from the request is never offered');
});

test('the requester gets no call-back and no approval buttons, and is told why', async () => {
  const s = await heldAcme();
  const m = panelModel(await s.getVendor('V-ACME'), 'ap-clerk');
  assert.equal(m.steps[0].youCan, false);
  assert.match(m.steps[0].whyNot!, /logged the request/);
  assert.equal(m.actions.some((a) => a.label === 'Approve'), false);
});

test('treasury can call back; after calling, it can no longer approve', async () => {
  const s = await heldAcme();
  let m = panelModel(await s.getVendor('V-ACME'), 'treasury');
  assert.ok(m.actions.some((a) => a.label.startsWith('Supplier confirmed')));
  await recordStep(s, 'V-ACME', m.actions.find((a) => a.label.startsWith('Supplier confirmed'))!.step, 'treasury', NOW);
  m = panelModel(await s.getVendor('V-ACME'), 'treasury');
  assert.equal(m.steps[0].done, true);
  assert.equal(m.actions.some((a) => a.label === 'Approve'), false);
  assert.match(m.steps.find((x) => x.label.startsWith('Approval 1'))!.whyNot!, /approver cannot be/);
});

test('only the colleague who works with the supplier sees the confirmation buttons', async () => {
  const s = await heldAcme();
  assert.equal(panelModel(await s.getVendor('V-ACME'), 'controller').actions.some((a) => a.label.startsWith('I expected')), false);
  const owner = panelModel(await s.getVendor('V-ACME'), 'owner-v-acme');
  assert.ok(owner.actions.some((a) => a.label === 'I did not expect this change'));
});

test('every action the panel offers is accepted by the gate without a violation', async () => {
  for (const viewer of ['ap-clerk', 'treasury', 'controller', 'cfo', 'owner-v-acme']) {
    const s = await heldAcme();
    for (const a of panelModel(await s.getVendor('V-ACME'), viewer).actions) {
      const copy = new MemoryStore();
      for (const r of await s.listVendors()) await copy.putVendor(r);
      await copy.putPayments(await s.getPayments());
      const r = await recordStep(copy, 'V-ACME', a.step, viewer, NOW);
      assert.ok(r.ok);
      if (r.ok && r.status.state === 'ON_HOLD') assert.deepEqual(r.status.violations, [], `${viewer}: ${a.label}`);
    }
  }
});

test('after the supplier denies it, the panel says rejected and offers nothing', async () => {
  const s = await heldAcme();
  await recordStep(s, 'V-ACME', { kind: 'callback', phoneUsed: acme.phoneOnFile, confirmed: false }, 'treasury', NOW);
  const m = panelModel(await s.getVendor('V-ACME'), 'controller');
  assert.match(m.headline.title, /rejected/);
  assert.deepEqual(m.actions, []);
});

test('steps and history name who did them: a real account by its Jira name, a demo persona by its role (23-nov)', async () => {
  assert.deepEqual(who('712020:c884c514-1a2b-4c3d-8e9f-0123456789ab'), { accountId: '712020:c884c514-1a2b-4c3d-8e9f-0123456789ab' });
  assert.deepEqual(who('5b10ac8d82e05b22cc7d4ef5'), { accountId: '5b10ac8d82e05b22cc7d4ef5' });
  assert.deepEqual(who('demo-treasury'), { name: 'Treasury (demo persona)' });
  assert.deepEqual(who('owner-v-acme'), { name: 'Colleague who works with the supplier (demo persona)' });
  assert.deepEqual(who('setup'), { name: 'Set up demo' });
  assert.deepEqual(who('claude-ap-agent'), { name: 'claude-ap-agent' }, 'anything else is shown as it is');

  const s = await heldAcme();
  await recordStep(s, 'V-ACME', { kind: 'callback', phoneUsed: acme.phoneOnFile, confirmed: true }, 'demo-treasury', NOW);
  const m = panelModel(await s.getVendor('V-ACME'), 'demo-controller');
  assert.deepEqual(m.steps[0].byWho, { name: 'Treasury (demo persona)' });
  assert.equal(m.steps[0].by, 'demo-treasury');
  assert.ok(m.history.every((h) => h.who.name || h.who.accountId));
  assert.equal(m.history[0].who.name, 'Treasury (demo persona)');
  assert.equal(m.history[0].event, 'Call-back on the number on file: the supplier confirmed the change · still on hold');
  await recordStep(s, 'V-ACME', { kind: 'approve' }, 'demo-controller', NOW);
  assert.equal((await s.getVendor('V-ACME'))!.history.at(-1)!.event, 'Approval 1 of 2 · still on hold');
});
