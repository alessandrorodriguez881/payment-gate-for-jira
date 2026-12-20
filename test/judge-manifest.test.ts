// The judges' build drops only the dev-check web trigger and its function.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-ignore: plain ES module script, no types
import { judgeManifest } from '../scripts/judge-manifest.mjs';

const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
const judge: string = judgeManifest(manifest);

test('judges manifest has no dev-check and no webtrigger module', () => {
  assert.ok(manifest.includes('dev-check'));
  assert.ok(!judge.includes('dev-check'));
  assert.ok(!/^\s*webtrigger:/m.test(judge));
});

test('judges manifest keeps every other line as it was', () => {
  const removed = manifest.split(/\r?\n/).filter((l) => !judge.split(/\r?\n/).includes(l));
  // The comment that marks the block as development-only (20-dec) goes with it.
  assert.deepEqual(removed.map((l) => l.trim()).filter((l) => !l.startsWith('#')), [
    'webtrigger:', '- key: dev-check', 'function: dev-check-fn', '- key: dev-check-fn', 'handler: index.devCheck',
  ]);
  for (const key of ['payment-gate-panel', 'payment-gate-context', 'payment-gate-page', 'payment-run-validator',
    'payment-gate-agent', 'payment-gate-mcp', 'can-pay-fn', 'resolver', 'on-issue-created']) {
    assert.ok(judge.includes(key), key);
  }
  assert.ok(judge.includes('permissions:') && judge.includes('write:page:confluence'));
});

test('a manifest with another web trigger is refused, not silently cut', () => {
  const other = manifest.replace('- key: dev-check\n', '- key: dev-check\n    - key: something-else\n      function: x\n');
  assert.throws(() => judgeManifest(other));
});
