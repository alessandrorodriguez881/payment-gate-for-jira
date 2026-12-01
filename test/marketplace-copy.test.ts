// The Marketplace copy: the judges' build under a second app id, never under the judges' own id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-ignore: plain ES module script, no types
import { appId, marketplaceManifest } from '../scripts/marketplace-copy.mjs';
// @ts-ignore: plain ES module script, no types
import { judgeManifest } from '../scripts/judge-manifest.mjs';

const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
const JUDGES = 'ari:cloud:ecosystem::app/014aa882-9d16-4345-bb75-71b974d27767';
const COPY = 'ari:cloud:ecosystem::app/00000000-1111-2222-3333-444444444444';

test("manifest.yml keeps the judges' app id", () => {
  assert.equal(appId(manifest), JUDGES);
});

test("the copy is the judges' build with only the app id changed", () => {
  const copy: string = marketplaceManifest(manifest, COPY);
  assert.equal(appId(copy), COPY);
  assert.ok(!copy.includes(JUDGES));
  assert.ok(!copy.includes('dev-check'));
  assert.equal(copy.replace(COPY, JUDGES), judgeManifest(manifest));
});

test("the copy never takes the judges' id or something that is not an app id", () => {
  assert.throws(() => marketplaceManifest(manifest, JUDGES), /judges/);
  assert.throws(() => marketplaceManifest(manifest, 'payment-gate'), /not an app id/);
  assert.throws(() => appId(manifest.replace(JUDGES, '')), /found 0/);
});

test('a CRLF manifest keeps its line endings', () => {
  const crlf = manifest.replace(/\r?\n/g, '\r\n');
  const copy: string = marketplaceManifest(crlf, COPY);
  assert.equal(appId(copy), COPY);
  assert.ok(!/[^\r]\n/.test(copy));
});
