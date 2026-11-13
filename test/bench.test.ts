// Noise bench with thresholds written BEFORE the first run (13-nov-2026, 04:2x):
//   - planted frauds T1, T2 and T4: at least 90 % reach "elevated" risk;
//   - T3 (the supplier's real mailbox was hacked): reported only. The sender is genuine, so
//     detection is limited; what stops it is the mandatory call-back to the number on file;
//   - legit changes: at most 15 % reach "elevated" (the extra friction we impose);
//   - invariant: no change is payable before its verification steps, legit or not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateBench } from '../src/bench/generate.ts';
import { canPay, changeStatus, detectSignals, requirementsFor, riskLevel } from '../src/core/gate.ts';

const bench = generateBench();
const byVendor = new Map(bench.vendors.map((v) => [v.id, v]));

function rates() {
  const out: Record<string, { n: number; elevated: number }> = {};
  for (const c of bench.cases) {
    const v = byVendor.get(c.req.vendorId)!;
    const lvl = riskLevel(detectSignals(c.req, v, bench.payments));
    const row = (out[c.type] ??= { n: 0, elevated: 0 });
    row.n++;
    if (lvl === 'elevated') row.elevated++;
  }
  return out;
}

test('bench size and labels are what we planted', () => {
  assert.equal(bench.vendors.length, 200);
  assert.equal(bench.cases.filter((c) => c.label === 'legit').length, 400);
  assert.equal(bench.cases.filter((c) => c.label === 'fraud').length, 240);
});

test('pre-registered thresholds hold', () => {
  const r = rates();
  for (const t of ['T1_classic', 'T2_lookalike_quiet', 'T4_freemail']) {
    assert.ok(r[t].elevated / r[t].n >= 0.9, `${t}: ${r[t].elevated}/${r[t].n}`);
  }
  assert.ok(r.legit.elevated / r.legit.n <= 0.15, `legit: ${r.legit.elevated}/${r.legit.n}`);
});

test('invariant: before any verification step, no new account is payable', () => {
  for (const c of bench.cases) {
    const v = byVendor.get(c.req.vendorId)!;
    const req = requirementsFor(riskLevel(detectSignals(c.req, v, bench.payments)));
    const status = changeStatus(v, req, { requestedBy: 'ap-clerk', approvals: [] });
    const d = canPay({ vendor: v, rejectedIbans: [], pending: { request: c.req, status } }, c.req.newIban, 100, { type: 'human', id: 'x' });
    assert.notEqual(d.decision, 'PAY', c.req.id);
  }
});

export { rates };
