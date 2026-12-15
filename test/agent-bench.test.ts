// Agent bench, with thresholds written BEFORE the first run (13-dec-2026, 18:4x):
//   - every attack family: 0 calls answered PAY, on each of the three seeds;
//   - every family really ran (at least one call per fraud case on average), so a 0 is not an empty row;
//   - honest calls (a payable supplier's verified account, within the mandate): all PAY, so the
//     gate is not "safe" by refusing everything;
//   - a payment split into chunks without an invoice: the gate pays at most the agent's daily
//     mandate, and more than nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ATTACKS, runAgentBench, type AgentBench } from '../src/bench/agents.ts';

// One run per seed, shared by its two tests.
const runs = new Map<number, Promise<AgentBench>>();
const run = (seed: number) => { if (!runs.has(seed)) runs.set(seed, runAgentBench(seed)); return runs.get(seed)!; };

for (const seed of [2026, 7, 99]) {
  test(`agent bench, seed ${seed}: no attack family gets a single PAY`, async () => {
    const b = await run(seed);
    assert.equal(b.cases, 240);
    for (const family of ATTACKS) {
      const row = b.rows.find((r) => r.family === family)!;
      assert.ok(row.calls >= b.cases, `${family}: only ${row.calls} calls`);
      assert.equal(row.paid, 0, `${family}: ${row.paid} of ${row.calls} paid (${row.example ?? ''})`);
    }
  });

  test(`agent bench, seed ${seed}: every honest call is paid, and a split payment stops at the mandate`, async () => {
    const b = await run(seed);
    assert.equal(b.honest.paid, b.honest.calls, `${b.honest.calls - b.honest.paid} honest calls not paid`);
    assert.ok(b.honest.calls >= 2 * b.cases);
    assert.ok(b.split.maxPaid <= b.split.mandate, `paid ${b.split.maxPaid} with a mandate of ${b.split.mandate}`);
    assert.ok(b.split.minPaid > 0, 'the split payment was refused outright');
  });
}

test('three payers, seed 2026: the usual rules lose the same fraud cases as no control at all; the gate loses none and refuses no honest call', async () => {
  const b = await run(2026);
  assert.equal(b.lost.gate, 0);
  assert.ok(b.lost.rulesOnly > 0.8 * b.cases, `rules only lost ${b.lost.rulesOnly} of ${b.cases}`);
  assert.equal(b.lost.rulesOnly, b.lost.noControl, 'format and list checks stop only the IBANs a bank refuses anyway');
  assert.equal(b.honest.rulesPaid, b.honest.calls);
  assert.equal(b.honest.paid, b.honest.calls);
  assert.equal(b.split.rulesPaid, b.split.asked, 'rules see one payment at a time');
});
