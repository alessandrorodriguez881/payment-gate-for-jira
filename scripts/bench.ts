// Prints the noise-bench table that BENCH.md and the README quote. Run: npm run bench
import { generateBench } from '../src/bench/generate.ts';
import { detectSignals, riskLevel } from '../src/core/gate.ts';

const seeds = [2026, 7, 99];
const types = ['T1_classic', 'T2_lookalike_quiet', 'T3_real_mailbox', 'T4_freemail', 'legit'];
const table: Record<string, string[]> = Object.fromEntries(types.map((t) => [t, []]));

for (const seed of seeds) {
  const b = generateBench(seed);
  const byVendor = new Map(b.vendors.map((v) => [v.id, v]));
  const count: Record<string, { n: number; e: number }> = {};
  for (const c of b.cases) {
    const lvl = riskLevel(detectSignals(c.req, byVendor.get(c.req.vendorId)!, b.payments));
    const row = (count[c.type] ??= { n: 0, e: 0 });
    row.n++;
    if (lvl === 'elevated') row.e++;
  }
  for (const t of types) table[t].push(`${count[t].e}/${count[t].n} (${((100 * count[t].e) / count[t].n).toFixed(1)} %)`);
}

console.log(`| Case type | ${seeds.map((s) => `Seed ${s}`).join(' | ')} |`);
console.log(`|---|${seeds.map(() => '---').join('|')}|`);
for (const t of types) console.log(`| ${t} | ${table[t].join(' | ')} |`);

// The agent bench (13-dec): what an AI agent that believed a fraud email could get paid.
import { ATTACKS, runAgentBench } from '../src/bench/agents.ts';

const agents = await Promise.all(seeds.map((s) => runAgentBench(s)));
const en = (n: number) => n.toLocaleString('en-US');
console.log(`\n| What the fooled agent asked (${agents[0].cases} fraud cases per seed) | ${seeds.map((s) => `Seed ${s}`).join(' | ')} |`);
console.log(`|---|${seeds.map(() => '---').join('|')}|`);
for (const f of ATTACKS) console.log(`| ${f} | ${agents.map((a) => { const r = a.rows.find((x) => x.family === f)!; return `${en(r.paid)} of ${en(r.calls)} paid`; }).join(' | ')} |`);
const total = (a: (typeof agents)[number]) => a.rows.reduce((n, r) => n + r.calls, 0);
console.log(`| **All attacks** | ${agents.map((a) => `**${en(a.rows.reduce((n, r) => n + r.paid, 0))} of ${en(total(a))} paid**`).join(' | ')} |`);
console.log(`| Honest calls: a payable supplier's verified account, within the mandate | ${agents.map((a) => `${en(a.honest.paid)} of ${en(a.honest.calls)} paid`).join(' | ')} |`);
console.log(`| ${en(agents[0].split.asked)} split into chunks of ${en(agents[0].split.chunk)}, no invoice number | ${agents.map((a) => `${en(a.split.minPaid)}-${en(a.split.maxPaid)} paid (mandate ${en(a.split.mandate)})`).join(' | ')} |`);

// Three payers, the same calls (16-dec; lesson from the Airwallex winners): no control, the usual rules only, and the gate.
const sum = (f: (a: (typeof agents)[number]) => number) => agents.reduce((n, a) => n + f(a), 0);
const cases = en(sum((a) => a.cases));
const calls = en(sum((a) => a.rows.reduce((n, r) => n + r.calls, 0)));
const honestCalls = en(sum((a) => a.honest.calls));
console.log(`\n| The same calls, three payers (seeds ${seeds.join(', ')}) | No control: pays what it is asked | Rules only: supplier, IBAN checksum, account on file, limit | Payment Gate |`);
console.log('|---|---|---|---|');
console.log(`| Fraud cases in which the fraudster's account gets paid | ${en(sum((a) => a.lost.noControl))} of ${cases} | ${en(sum((a) => a.lost.rulesOnly))} of ${cases} | ${en(sum((a) => a.lost.gate))} of ${cases} |`);
console.log(`| Attack calls answered "pay" | ${calls} of ${calls} | ${en(sum((a) => a.rows.reduce((n, r) => n + r.rulesPaid, 0)))} of ${calls} | ${en(sum((a) => a.rows.reduce((n, r) => n + r.paid, 0)))} of ${calls} |`);
console.log(`| Honest calls refused by mistake | 0 of ${honestCalls} | ${en(sum((a) => a.honest.calls - a.honest.rulesPaid))} of ${honestCalls} | ${en(sum((a) => a.honest.calls - a.honest.paid))} of ${honestCalls} |`);
console.log(`| ${en(agents[0].split.asked)} split into chunks of ${en(agents[0].split.chunk)}, no invoice number | ${en(agents[0].split.asked)} paid | ${en(Math.max(...agents.map((a) => a.split.rulesPaid)))} paid | ${en(Math.max(...agents.map((a) => a.split.maxPaid)))} paid, then a person checks |`);
