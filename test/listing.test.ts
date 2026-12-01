// The Marketplace listing text stays within Atlassian's limits (marketplace/LISTING.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const listing = readFileSync(new URL('../marketplace/LISTING.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
// "### <field> (max N)" followed by a ```text block holding exactly what is pasted into the form.
const fields = [...listing.matchAll(/^### (.+?) \(max (\d+)\)\n```text\n([\s\S]*?)\n```/gm)]
  .map(([, name, max, text]) => ({ name, max: Number(max), text }));

test('every listing field fits its limit', () => {
  assert.ok(fields.length >= 14, `found ${fields.length} fields`);
  for (const f of fields) {
    assert.ok(f.text.trim().length > 0, `${f.name} is empty`);
    assert.ok(f.text.length <= f.max, `${f.name}: ${f.text.length} > ${f.max}`);
  }
});

test('exactly three highlights, each with a title, a text and a caption', () => {
  for (const n of [1, 2, 3]) {
    for (const part of ['title', 'text', 'caption']) {
      assert.equal(fields.filter((f) => f.name === `Highlight ${n} ${part}`).length, 1, `Highlight ${n} ${part}`);
    }
  }
  assert.equal(fields.filter((f) => f.name.startsWith('Highlight 4')).length, 0);
});

test('the name avoids the words Atlassian rejects', () => {
  const name = fields.find((f) => f.name === 'App name')?.text ?? '';
  assert.ok(!/^jira\b/i.test(name), 'a name may not start with "Jira"');
  assert.ok(!/\b(app|add-on|plugin|beta|atlassian)\b/i.test(name), name);
});
