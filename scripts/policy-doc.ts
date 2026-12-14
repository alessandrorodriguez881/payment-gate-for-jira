// Writes docs/POLICY.md from the same rules the app cites and writes to Confluence (14-dec), so the policy
// can be read in the repo, rule by rule, without a Confluence site. Run: npm run policy-doc
// test/policy-doc.test.ts fails if docs/POLICY.md no longer matches the code.
import { writeFileSync } from 'node:fs';
import { policySections } from '../src/core/policy-text.ts';
import { DEFAULT_POLICY } from '../src/core/gate.ts';

export function policyMarkdown(): string {
  const out = [
    `# ${DEFAULT_POLICY.id}: the rules Payment Gate applies`,
    '',
    '[← Back to the README](../README.md)',
    '',
    'Made by `npm run policy-doc` from `src/core/policy-text.ts`, the same text the demo writes to Confluence. Every warning sign, hold and answer in the app cites one of these sections (for example "AP-POL-07 §2.1"). The rules live in the code; this page and the Confluence page are their readable copies, and editing them changes nothing.',
    '',
  ];
  for (const ch of policySections()) {
    out.push(`## ${ch.title}`, '');
    for (const s of ch.sections) {
      out.push(`### §${s.id} ${s.title}`, '');
      for (const p of s.text) out.push(p, '');
    }
  }
  return out.join('\n').replace(/\n+$/, '\n');
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/policy-doc.ts')) {
  writeFileSync(new URL('../docs/POLICY.md', import.meta.url), policyMarkdown());
  console.log('docs/POLICY.md written');
}
