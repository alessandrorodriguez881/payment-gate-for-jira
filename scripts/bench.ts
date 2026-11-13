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
