// docs/POLICY.md (14-dec) is the readable copy of the rules the app cites. It is made from the code by
// `npm run policy-doc`; this fails if the two drift apart, so the page never says what the app does not do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { policyMarkdown } from '../scripts/policy-doc.ts';

test('docs/POLICY.md matches the rules in the code (npm run policy-doc)', () => {
  const doc = readFileSync(new URL('../docs/POLICY.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(doc, policyMarkdown(), 'run npm run policy-doc');
  for (const id of ['1.1', '2.1', '2.6', '2.7', '3.2', '5.1']) assert.match(doc, new RegExp(`### §${id.replace('.', '\\.')} `));
});
