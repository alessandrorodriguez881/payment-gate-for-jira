// The AI agents' daily limit on the Settings tab (19-dec): only a Jira admin changes it, can-pay uses it at
// once, a typing slip is refused instead of read another way, and every change is kept with who made it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort } from '../src/forge/jira.ts';
import { adminOnly } from '../src/forge/site.ts';
import { canPayTool, setupDemo } from '../src/forge/handlers.ts';
import { agentLimitView, readLimit, setAgentLimit, DEMO_AGENT_LIMIT, LIMIT_FORMAT, MAX_AGENT_LIMIT } from '../src/forge/agent-limit.ts';
import { UNKNOWN_AGENT } from '../src/forge/caller.ts';
import { VENDORS } from '../src/core/demo-data.ts';

const NOW = '2026-12-19T09:00:00Z';
const LATER = '2026-12-19T09:05:00Z';
const jira = { isAdmin: async (accountId: string) => accountId === 'admin-1' } as unknown as JiraPort;
const blue = VENDORS.find((v) => v.id === 'V-BLUE')!;
const pay = (store: MemoryStore, amount: number, agent = 'agent-1', at = LATER) =>
  canPayTool(store, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount }, agent, at);
const asAdmin = (store: MemoryStore, who: string, limit: unknown, at = LATER) =>
  adminOnly(jira, who, "change the AI agents' daily limit", () => setAgentLimit(store, limit, who, at));

test('readLimit: digits, thousands in groups of three and up to two decimals; "25.000" is never 25 and "25,5" never 255', () => {
  for (const [raw, limit] of [['25000', 25_000], ['25,000', 25_000], ['25 000', 25_000], ['25\u00a0000', 25_000], ['25\u202f000', 25_000], [' 10,000.5 ', 10_000.5], ['1,000,000.25', 1_000_000.25], ['0', 0], [12_900.5, 12_900.5], ['100000000', MAX_AGENT_LIMIT]] as const) {
    assert.deepEqual(readLimit(raw), { ok: true, limit }, String(raw));
  }
  // The fresh-eyes review of 19-dec: "25,5" was saved as 255 and "1,5" as 15. A decimal comma is refused now.
  for (const raw of ['25,5', '1,5', '25000,50', '25,50', '1_0', '10_000', '1,00,000', '25,0000', ',000', '25,', '\uFF12\uFF15000', '25.000', '1.000.000', '-5', '-0', 'abc', '', '   ', '1e6', '0x10', '25,000.555', 'Infinity', 'NaN', null, undefined, true, [5], {}, -1, 1e21, Number.NaN]) {
    const r = readLimit(raw);
    assert.equal(r.ok, false, JSON.stringify(raw));
  }
  assert.deepEqual(readLimit('25.000'), { ok: false, message: LIMIT_FORMAT });
  const big = readLimit('100000000.01');
  assert.ok(!big.ok && /at most 100,000,000/.test(big.message));
});

test('only a Jira admin changes the limit; the next can-pay call uses it, and what was cleared today still counts', async () => {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  assert.equal(await store.getMandate('*'), DEMO_AGENT_LIMIT);
  assert.equal((await pay(store, 12_900)).decision, 'PAY', '12,900 of 25,000');

  const no = await asAdmin(store, 'clerk-1', '5000');
  assert.equal(no.ok, false);
  assert.match((no as { message: string }).message, /Only a Jira admin can change the AI agents' daily limit/);
  assert.equal(await store.getMandate('*'), DEMO_AGENT_LIMIT, 'nothing was written');

  const yes = await asAdmin(store, 'admin-1', '20,000');
  assert.deepEqual(yes, { ok: true, limit: 20_000, before: DEMO_AGENT_LIMIT });
  const over = await pay(store, 10_000);
  assert.equal(over.decision, 'ESCALATE', '12,900 already cleared + 10,000 is above 20,000');
  assert.match(over.reasons.join(' '), /already cleared 12,900 today; with this payment it would pass its daily mandate \(20,000\)/);
  assert.equal((await pay(store, 7_000)).decision, 'PAY', '19,900 of 20,000');
  assert.equal((await pay(store, 5_000, 'agent-2')).decision, 'PAY', 'each agent account has its own day');

  // 0: every agent payment needs a person.
  assert.equal((await asAdmin(store, 'admin-1', '0')).ok, true);
  const zero = await pay(store, 1, 'agent-3');
  assert.equal(zero.decision, 'ESCALATE');
  assert.match(zero.reasons.join(' '), /above this agent's mandate \(0\)/);

  // A slip is refused and the limit stays as it was.
  const slip = await asAdmin(store, 'admin-1', '25.000');
  assert.deepEqual(slip, { ok: false, message: LIMIT_FORMAT });
  assert.equal(await store.getMandate('*'), 0);
});

test('the Settings tab shows the limit, what each agent account was cleared for today, and who changed it', async () => {
  const store = new MemoryStore();
  assert.deepEqual(await agentLimitView(store, NOW), { limit: 0, day: '2026-12-19', today: [], changes: [] }, 'a new site: 0, every agent payment needs a person');

  await setupDemo(store, NOW);
  await pay(store, 12_900, 'agent-1');
  await pay(store, 3_000, UNKNOWN_AGENT);
  await pay(store, 4_000, 'agent-2');
  await asAdmin(store, 'admin-1', '30000', LATER);
  await asAdmin(store, 'admin-1', '30000', LATER);   // the same limit again: not a change

  const v = await agentLimitView(store, LATER);
  assert.equal(v.limit, 30_000);
  assert.deepEqual(v.today, [
    { accountId: 'agent-1', amount: 12_900, known: true },
    { accountId: 'agent-2', amount: 4_000, known: true },
    { accountId: UNKNOWN_AGENT, amount: 3_000, known: false },
  ]);
  assert.deepEqual(v.changes, [
    { at: LATER, limit: 30_000, before: DEMO_AGENT_LIMIT, via: 'settings', by: 'admin-1' },
    { at: NOW, limit: DEMO_AGENT_LIMIT, before: 0, via: 'demo' },
  ], 'newest first; saving the same limit again is not a change');

  // "Set up demo" again puts 25,000 back, starts the day from zero and says so in the changes.
  await setupDemo(store, '2026-12-19T10:00:00Z');
  const again = await agentLimitView(store, '2026-12-19T10:00:00Z');
  assert.equal(again.limit, DEMO_AGENT_LIMIT);
  assert.deepEqual(again.today, []);
  assert.deepEqual(again.changes[0], { at: '2026-12-19T10:00:00Z', limit: DEMO_AGENT_LIMIT, before: 30_000, via: 'demo' });

  // Another UTC day: nothing cleared yet. The list of changes never grows without end.
  assert.deepEqual((await agentLimitView(store, '2026-12-20T00:00:01Z')).today, []);
  for (let i = 1; i <= 30; i++) await asAdmin(store, 'admin-1', String(i * 1_000));
  assert.equal((await store.getMandateChanges()).length, 20);
  assert.equal((await agentLimitView(store, LATER)).changes.length, 5, 'the tab shows the last five');
});

test('while an agent is being answered, saving waits for it; if the gate stays busy, nothing is saved', async () => {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  const order: string[] = [];
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const busy = store.withMandateLock(async () => { order.push('agent'); await gate; order.push('agent done'); });
  const save = setAgentLimit(store, '1000', 'admin-1', LATER).then((r) => { order.push('saved'); return r; });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(order, ['agent'], 'the change waits for the call in progress');
  open();
  await busy;
  assert.equal((await save).ok, true);
  assert.deepEqual(order, ['agent', 'agent done', 'saved']);

  const { MandateBusy } = await import('../src/forge/store.ts');
  class Stuck extends MemoryStore { override withMandateLock<T>(): Promise<T> { return Promise.reject(new MandateBusy('busy')); } }
  const stuck = new Stuck();
  await setupDemo(stuck, NOW);
  const r = await setAgentLimit(stuck, '1000', 'admin-1', LATER);
  assert.equal(r.ok, false);
  assert.match((r as { message: string }).message, /answering an AI agent right now/);
  assert.equal(await stuck.getMandate('*'), DEMO_AGENT_LIMIT);
});

// The real store needs the Forge SDK (npm install); without it this test is skipped.
const kvsSdk = await import('@forge/kvs').then(() => true, () => false);
test('the real store: the day per agent and the last 20 changes, in two keys', { skip: kvsSdk ? false : 'needs npm install (@forge/kvs)' }, async () => {
  const { KvsStore } = await import('../src/forge/kvs-store.ts');
  const kv = new Map<string, unknown>();
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const g = globalThis as unknown as { __forge_fetch__?: unknown };
  const before = g.__forge_fetch__;
  g.__forge_fetch__ = async (_meta: unknown, path: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    if (path === '/api/v1/get') return kv.has(body.key) ? json({ key: body.key, value: kv.get(body.key) }) : json({ code: 'KEY_NOT_FOUND', message: 'Key not found' }, 404);
    if (path === '/api/v1/set') { kv.set(body.key, body.value); return new Response(null, { status: 204 }); }
    if (path === '/api/v1/delete') { kv.delete(body.key); return new Response(null, { status: 204 }); }
    return json({ code: 'UNEXPECTED', message: path }, 500);
  };
  try {
    const store = new KvsStore();
    assert.deepEqual(await store.getMandateDay('2026-12-19'), {});
    assert.deepEqual(await store.getMandateChanges(), []);
    await store.addMandateUsed('agent-1', '2026-12-19', 12_900);
    await store.addMandateUsed(UNKNOWN_AGENT, '2026-12-19', 3_000);
    assert.deepEqual(await store.getMandateDay('2026-12-19'), { 'agent-1': 12_900, [UNKNOWN_AGENT]: 3_000 });
    assert.deepEqual(await store.getMandateDay('2026-12-20'), {}, 'another day');
    for (let i = 1; i <= 25; i++) await store.addMandateChange({ at: NOW, limit: i, before: i - 1, via: 'settings', by: 'admin-1' });
    const changes = await store.getMandateChanges();
    assert.equal(changes.length, 20);
    assert.equal(changes[0].limit, 25, 'newest first');
    assert.deepEqual([...kv.keys()].sort(), ['mandate:changes', 'mandate:used']);
  } finally {
    g.__forge_fetch__ = before;
  }
});
