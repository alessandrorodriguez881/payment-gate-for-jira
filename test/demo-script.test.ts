// "npm run demo" (14-dec): the README promises the Luma story offline, with no Jira site, no account and no
// network. This runs the script as a judge would and checks that each step still says what it says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('npm run demo tells the Luma story offline: on hold, HOLD for the fooled agent, the file checked, signed and the changed copy refused', () => {
  const r = spawnSync(process.execPath, ['--import', './tools/ts-resolve.mjs', 'scripts/demo.ts'], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout;
  assert.match(out, /Supplier: Luma Print S\.r\.l\. \(demo\)/);
  assert.match(out, /Luma Print S\.r\.l\. \(demo\) is on hold at once/);
  assert.match(out, /policy §2\.6/, 'the email\'s order to AI assistants is a warning sign');
  const signs = [...out.matchAll(/^ {3}- (HIGH|MEDIUM|LOW) \(policy/gm)].map((m) => m[1]);
  assert.deepEqual(signs, [...signs].sort((x, y) => ['HIGH', 'MEDIUM', 'LOW'].indexOf(x) - ['HIGH', 'MEDIUM', 'LOW'].indexOf(y)), 'the signs come strongest first, as in the panel');
  assert.equal(signs.length, 6);
  assert.match(out, /^4\..*\n {3}HOLD: /m, 'the fooled agent gets HOLD');
  assert.match(out, /Line 2 · Luma Print S\.r\.l\. \(demo\) · HOLD/);
  assert.match(out, /keeps only the 1 payable payment/);
  assert.match(out, /Approved 2 of 2, by the demo CFO: SIGNED/);
  assert.match(out, /the signed file: this is exactly the file two people approved/);
  assert.match(out, /Verify before upload: this is not the signed file: do not upload it/);
  assert.ok(!/GB82WEST12345698765432/.test(out.split('2. The app reads it')[1] ?? ''), 'after the ticket itself, accounts are shown masked');
});
