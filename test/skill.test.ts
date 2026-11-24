// The skill.md that other AI agents read quotes the gate's answers. If the gate's words change,
// this test fails, so the skill never teaches an agent an answer the gate does not give (24-nov).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MemoryStore } from '../src/forge/store.ts';
import { canPayTool, onChangeRequest, setupDemo } from '../src/forge/handlers.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';

const NOW = '2026-12-07T09:00:00Z';
const skill = readFileSync(new URL('../skills/payment-gate/SKILL.md', import.meta.url), 'utf8');
const quoted = (decision: string) => {
  const m = skill.match(new RegExp('\\*\\*Gate:\\*\\* `' + decision + '` · ([^·]+) · "([^"]+)"'));
  assert.ok(m, `the skill quotes a ${decision} answer`);
  return { rule: m![1].trim(), text: m![2] };
};

test('the skill\'s HOLD example is what the gate answers for Acme\'s new account', async () => {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  const cr1 = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req;
  const r = await onChangeRequest(s, 'PAY-1', cr1, 'ap-clerk', NOW);
  assert.ok(r.ok);
  const d = await canPayTool(s, { vendorId: 'V-ACME', iban: cr1.newIban, amount: 48_250 }, 'claude', NOW);
  const q = quoted('HOLD');
  assert.equal(d.decision, 'HOLD');
  assert.equal(d.rule, q.rule);
  assert.equal(d.reasons.join(' '), q.text);
  assert.match(skill, /bank-detail change \(PAY-1\)/, 'Acme\'s request is PAY-1 in the demo');
});

test('the skill\'s ESCALATE example is what the gate answers when the daily mandate runs out', async () => {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  const blue = VENDORS.find((v) => v.id === 'V-BLUE')!;
  const first = await canPayTool(s, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount: 12_900 }, 'claude', NOW);
  assert.equal(first.decision, 'PAY');
  const second = await canPayTool(s, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount: 14_000 }, 'claude', NOW);
  const q = quoted('ESCALATE');
  assert.equal(second.decision, 'ESCALATE');
  assert.equal(second.rule, q.rule);
  assert.equal(second.reasons.join(' '), q.text);
});
