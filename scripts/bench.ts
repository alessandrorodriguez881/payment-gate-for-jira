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
