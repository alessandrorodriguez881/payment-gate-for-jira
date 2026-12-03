// can-pay by invoice (final review, 2-dec): an agent that asks again about the same invoice does not spend
// its daily mandate twice. The same number with other details is ESCALATE; without a number every PAY counts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import { canPayTool, setupDemo } from '../src/forge/handlers.ts';
import { VENDORS } from '../src/core/demo-data.ts';

const NOW = '2026-12-07T09:00:00Z';
const DAY = NOW.slice(0, 10);
const blue = VENDORS.find((v) => v.id === 'V-BLUE')!;

async function demo() {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  return s;
}
const ask = (s: MemoryStore, amount: number, invoice?: string, agent = 'agent-inv', iban = blue.verifiedIban) =>
  canPayTool(s, { vendorId: 'V-BLUE', iban, amount, ...(invoice === undefined ? {} : { invoice }) }, agent, NOW);

test('the same invoice asked twice is PAY both times and counted once', async () => {
  const s = await demo();
  assert.equal((await ask(s, 12_900, 'INV-2026-0042')).decision, 'PAY');
  const again = await ask(s, 12_900, 'INV-2026-0042');
  assert.equal(again.decision, 'PAY');
  assert.match(again.text, /not counted twice\. If it was paid, do not pay it again\./);
  assert.equal(await s.getMandateUsed('agent-inv', DAY), 12_900);
  // 12,100 of the 25,000 mandate is left: a second invoice of 12,000 passes, a third of 1,000 does not.
  assert.equal((await ask(s, 12_000, 'INV-2026-0043')).decision, 'PAY');
  assert.equal((await ask(s, 1_000, 'INV-2026-0044')).decision, 'ESCALATE');
  assert.equal(await s.getMandateUsed('agent-inv', DAY), 24_900);
});

test('without an invoice number every PAY still counts (the safe side)', async () => {
  const s = await demo();
  assert.equal((await ask(s, 12_900)).decision, 'PAY');
  assert.equal((await ask(s, 12_900)).decision, 'ESCALATE');
  assert.equal(await s.getMandateUsed('agent-inv', DAY), 12_900);
});

test('the same invoice number with another amount, account or supplier is ESCALATE and counts nothing', async () => {
  const s = await demo();
  assert.equal((await ask(s, 12_900, 'INV-7')).decision, 'PAY');
  assert.equal((await ask(s, 13_900, 'INV-7')).decision, 'ESCALATE');
  assert.equal((await ask(s, 12_900, 'INV-7', 'agent-inv', 'IE29AIBK93115212345678')).decision, 'ESCALATE');
  const luma = VENDORS.find((v) => v.name.startsWith('Luma'))!;
  const other = await canPayTool(s, { vendorId: luma.id, iban: luma.verifiedIban, amount: 12_900, invoice: 'INV-7' }, 'agent-inv', NOW);
  assert.equal(other.decision, 'ESCALATE');
  assert.match(other.text, /already cleared today for another supplier, account or amount: a person must check it/);
  assert.equal(await s.getMandateUsed('agent-inv', DAY), 12_900);
});

test('asking again re-checks the gate: a mandate lowered since the first answer gives ESCALATE', async () => {
  const s = await demo();
  assert.equal((await ask(s, 12_900, 'INV-9')).decision, 'PAY');
  await s.putMandate('agent-inv', 10_000);
  assert.equal((await ask(s, 12_900, 'INV-9')).decision, 'ESCALATE');
  assert.equal(await s.getMandateUsed('agent-inv', DAY), 12_900);
});

test('invoice numbers match as people write them, and count per agent and per day', async () => {
  const s = await demo();
  assert.equal((await ask(s, 12_900, ' inv-2026-0042 ')).decision, 'PAY');
  assert.match((await ask(s, 12_900, 'INV-2026-0042')).text, /not counted twice/);
  // Another agent's answer is its own: the same invoice counts for that agent.
  assert.equal((await ask(s, 12_900, 'INV-2026-0042', 'agent-other')).decision, 'PAY');
  assert.equal(await s.getMandateUsed('agent-other', DAY), 12_900);
  // A new day starts from zero: the invoice counts once more.
  const tomorrow = '2026-12-08T09:00:00Z';
  const d = await canPayTool(s, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount: 12_900, invoice: 'INV-2026-0042' }, 'agent-inv', tomorrow);
  assert.equal(d.decision, 'PAY');
  assert.doesNotMatch(d.text, /not counted twice/);
  assert.equal(await s.getMandateUsed('agent-inv', tomorrow.slice(0, 10)), 12_900);
});
