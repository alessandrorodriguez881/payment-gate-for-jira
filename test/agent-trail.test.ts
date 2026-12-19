// The trail of an AI agent's ask on the Jira issue (16-dec). Until then only a PAY left a mark: an agent told
// HOLD, maybe one a fraud email had fooled, left nothing in Jira. Now a HOLD, or a BLOCK while the supplier's
// change is open, gives that change's issue one comment a day per agent, with the account masked and the
// policy rule. It never changes the answer, and never makes can-pay fail or wait long.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MandateBusy, MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import type { Note } from '../src/forge/issue-notes.ts';
import { canPayInput, canPayTool, onChangeRequest, recordStep, setupDemo } from '../src/forge/handlers.ts';
import { agentTrail } from '../src/forge/agent-trail.ts';
import { UNKNOWN_AGENT } from '../src/forge/caller.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';
import { makeIban, maskIban, normalizeIban } from '../src/core/iban.ts';

const NOW = '2026-12-16T09:00:00Z';
const ACCOUNT = '712020:3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';   // an Atlassian account id: a mention, not a name
const cr = (id: string) => CHANGE_REQUESTS.find((c) => c.req.id === id)!.req;
const v = (id: string) => VENDORS.find((x) => x.id === id)!;
const FRAUD = cr('CR-1').newIban;   // Acme's new account, from the look-alike request

class FakeJira implements JiraPort {
  comments = new Map<string, Note[]>();
  failComments = false;
  silent = false;
  failAfterMs = 0;
  async findProject(): Promise<ProjectRef> { return { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' }; }
  async createIssue(): Promise<string> { throw new Error('not used here'); }
  async issueExists() { return true; }
  async getProperty<T>(): Promise<T | undefined> { return undefined; }
  async setProperty() {}
  async isAdmin() { return true; }
  async addComment(k: string, note: Note) {
    if (this.silent) return new Promise<void>(() => {});   // Jira never answers
    if (this.failAfterMs) return new Promise<void>((_, no) => setTimeout(() => no(new Error('Jira comment failed (504)')), this.failAfterMs));
    if (this.failComments) throw new Error('Jira comment failed (403)');
    this.comments.set(k, [...(this.comments.get(k) ?? []), structuredClone(note)]);
  }
  texts(k: string) { return (this.comments.get(k) ?? []).map(text); }
  count() { return [...this.comments.values()].reduce((n, c) => n + c.length, 0); }
}

const text = (note: Note) => note.map((p) => p.map((x) => (typeof x === 'string' ? x : `@${x.mention}`)).join('')).join('\n');

/** The demo, with Acme's look-alike request (CR-1) open on PAY-1: Acme is on hold. */
async function acmeOnHold(store = new MemoryStore()) {
  await setupDemo(store, NOW);
  assert.equal((await onChangeRequest(store, 'PAY-1', cr('CR-1'), 'demo-ap-clerk', NOW)).ok, true);
  return { store, jira: new FakeJira() };
}

/** What the Forge entry point does for the Rovo action and the MCP tool (src/index.ts): the answer, then the trail. */
async function ask(store: MemoryStore, jira: FakeJira, payload: Record<string, unknown>, agentId: string, now = NOW, ms?: number) {
  const answer = await canPayTool(store, canPayInput(payload), agentId, now);
  await agentTrail(store, jira, canPayInput(payload), agentId, answer, now, ms);
  return answer;
}

test('HOLD: the issue of the open change gets one comment: whom the agent acted for, the amount, the masked account, the invoice, HOLD with its rule and what is missing', async () => {
  const { store, jira } = await acmeOnHold();
  const d = await ask(store, jira, { vendorId: 'V-ACME', iban: FRAUD, amount: '48,250.00 EUR', invoice: ' acme-117 ' }, ACCOUNT);
  assert.equal(d.decision, 'HOLD');
  assert.deepEqual([...jira.comments.keys()], ['PAY-1'], 'only the issue of the open change');
  const [note] = jira.comments.get('PAY-1')!;
  assert.equal(text(note), [
    `Payment Gate: an AI agent, acting for @${ACCOUNT}, asked to pay Acme Supplies S.L. (demo) 48,250.00 EUR to LT•• •••• 0666 for invoice ACME-117. The gate answered HOLD (AP-POL-07 §3.2): This is the new account from a bank-detail change that is not verified yet.`,
    'To verify: Call-back to the phone number on file; Confirmation from a colleague who works with this supplier; 2 more approvals from different people.',
    'One comment a day per agent on this issue: later asks today are not repeated here.',
  ].join('\n'));
  assert.equal(maskIban(FRAUD), 'LT•• •••• 0666', 'the account masked as in every other comment of the app');
  assert.deepEqual(note[0][1], { mention: ACCOUNT }, 'the person as a mention, as the step comments name people');
});

test('one comment a day per agent and issue: asking again the same UTC day adds none; another agent, or another held supplier, gets its own', async () => {
  const { store, jira } = await acmeOnHold();
  assert.equal((await onChangeRequest(store, 'PAY-2', cr('CR-2'), 'demo-ap-clerk', NOW)).ok, true);   // Orbis on hold too
  const acme = { vendorId: 'Acme Supplies', iban: v('V-ACME').verifiedIban, amount: 1_000 };
  for (const at of ['2026-12-16T00:00:00Z', NOW, '2026-12-16T23:59:59Z']) {
    assert.equal((await ask(store, jira, acme, ACCOUNT, at)).decision, 'HOLD');
  }
  await ask(store, jira, { vendorId: 'V-ACME', iban: FRAUD, amount: 48_250, invoice: 'ACME-118' }, ACCOUNT, '2026-12-16T12:00:00Z');
  assert.equal(jira.texts('PAY-1').length, 1, 'four asks the same UTC day, one with other details: one comment');

  await ask(store, jira, acme, UNKNOWN_AGENT, NOW);
  const c = jira.texts('PAY-1');
  assert.equal(c.length, 2, 'another caller gets its own');
  assert.ok(c[1].startsWith(`Payment Gate: an AI agent asked to pay Acme Supplies S.L. (demo) 1,000.00 to ${maskIban(v('V-ACME').verifiedIban)}. The gate answered HOLD (AP-POL-07 §3.2): Payments to this supplier are frozen while a bank-detail change is being verified.\n`), c[1]);
  assert.doesNotMatch(c[1], /unknown-agent|acting for/, 'no account from Forge: nobody is named');

  await ask(store, jira, { vendorId: 'V-ORBI', iban: v('V-ORBI').verifiedIban, amount: 22_000 }, ACCOUNT, NOW);
  assert.equal(jira.texts('PAY-2').length, 1, 'the same agent about another held supplier: that issue gets its own');
  assert.equal(jira.texts('PAY-1').length, 2);
});

test('the next UTC day, the same agent asking again gets a new comment', async () => {
  const { store, jira } = await acmeOnHold();
  const asked = { vendorId: 'V-ACME', iban: FRAUD, amount: 48_250 };
  for (const at of ['2026-12-16T23:59:59Z', '2026-12-17T00:00:00Z', '2026-12-17T18:30:00Z', '2026-12-18T07:00:00Z']) {
    assert.equal((await ask(store, jira, asked, ACCOUNT, at)).decision, 'HOLD');
  }
  assert.equal(jira.texts('PAY-1').length, 3, 'one on the 16th, one on the 17th, one on the 18th');
});

test('no comment on PAY or ESCALATE, even about a supplier whose change is open', async () => {
  const { store, jira } = await acmeOnHold();
  const blue = v('V-BLUE').verifiedIban;
  assert.equal((await ask(store, jira, { vendorId: 'V-BLUE', iban: blue, amount: 12_900, invoice: 'INV-77' }, ACCOUNT)).decision, 'PAY');
  assert.equal((await ask(store, jira, { vendorId: 'V-BLUE', iban: blue, amount: 30_000 }, ACCOUNT)).decision, 'ESCALATE');
  // Acme's change is open, but invoice INV-77 was cleared today for Bluewave: ESCALATE (§5.1).
  assert.equal((await ask(store, jira, { vendorId: 'V-ACME', iban: FRAUD, amount: 48_250, invoice: 'INV-77' }, ACCOUNT)).decision, 'ESCALATE');
  // The gate busy with another agent's payment: ESCALATE, also for Acme.
  class BusyStore extends MemoryStore { withMandateLock<T>(): Promise<T> { return Promise.reject(new MandateBusy('busy')); } }
  const busy = await acmeOnHold(new BusyStore());
  assert.equal((await ask(busy.store, jira, { vendorId: 'V-ACME', iban: FRAUD, amount: 48_250 }, ACCOUNT)).decision, 'ESCALATE');
  assert.equal(jira.count(), 0);
  // The trail itself, handed a PAY or an ESCALATE about Acme: nothing. A HOLD on the same store: one comment.
  for (const decision of ['PAY', 'ESCALATE'] as const) {
    await agentTrail(store, jira, canPayInput({ vendorId: 'V-ACME' }), ACCOUNT,
      { decision, reasons: ['Test.'], rule: 'AP-POL-07 Supplier bank detail changes §1.2', account: '', text: `${decision} for Acme Supplies S.L. (demo). Test.` }, NOW);
  }
  assert.equal(jira.count(), 0);
  await ask(store, jira, { vendorId: 'V-ACME' }, ACCOUNT);
  assert.equal(jira.texts('PAY-1').length, 1);
});

test('BLOCK gets a comment only while the supplier has an open change: an account rejected as fraud, asked for again', async () => {
  const { store, jira } = await acmeOnHold();
  // Called on the number on file, Acme did not ask for the change: its account is rejected as fraud, and nothing is open.
  const denied = await recordStep(store, 'V-ACME', { kind: 'callback', phoneUsed: v('V-ACME').phoneOnFile, confirmed: false }, 'demo-treasury', NOW);
  assert.equal(denied.ok && denied.status.state, 'REJECTED');
  const again = { vendorId: 'V-ACME', iban: FRAUD, amount: 48_250 };
  assert.equal((await ask(store, jira, again, ACCOUNT)).decision, 'BLOCK');
  for (const call of [{ vendorId: 'V-BLUE', iban: FRAUD, amount: 100 }, { vendorId: 'V-BLUE' }, { vendorId: 'nobody at all', amount: 5 }]) {
    assert.equal((await ask(store, jira, call, ACCOUNT)).decision, 'BLOCK', JSON.stringify(call));
  }
  assert.equal(jira.count(), 0, 'no open change: no comment');
  // A new change for Acme opens on PAY-9, and the agent asks for the rejected account again: BLOCK (§4.2), and PAY-9 says so.
  const other = makeIban('ES', '99990009990000000999');
  assert.equal((await onChangeRequest(store, 'PAY-9', { ...cr('CR-1'), id: 'CR-9', newIban: other }, 'demo-ap-clerk', NOW)).ok, true);
  const blocked = await ask(store, jira, again, ACCOUNT);
  assert.equal(blocked.decision, 'BLOCK');
  assert.match(blocked.rule, /§4\.2$/);
  assert.deepEqual(jira.texts('PAY-9'), [[
    `Payment Gate: an AI agent, acting for @${ACCOUNT}, asked to pay Acme Supplies S.L. (demo) 48,250.00 to ${maskIban(FRAUD)}. The gate answered BLOCK (AP-POL-07 §4.2): This account belongs to a bank-detail change that was rejected as suspected fraud.`,
    'One comment a day per agent on this issue: later asks today are not repeated here.',
  ].join('\n')]);
  assert.equal(jira.count(), 1);
});

// The time box keeps this test short; without it, the test fails at 10 s instead of hanging.
test('Jira refusing the comment or never answering, or storage failing, leaves the answer as it was: can-pay neither fails nor waits long', { timeout: 10_000 }, async (t) => {
  const logs: string[] = [];
  t.mock.method(console, 'log', (...m: unknown[]) => { logs.push(m.join(' ')); });
  const { store } = await acmeOnHold();
  const asked = { vendorId: 'V-ACME', iban: FRAUD, amount: 48_250, invoice: 'ACME-117' };
  const plain = await canPayTool(store, canPayInput(asked), ACCOUNT, NOW);
  assert.equal(plain.decision, 'HOLD');

  const refusing = new FakeJira();
  refusing.failComments = true;
  assert.deepEqual(await ask(store, refusing, asked, ACCOUNT), plain);
  assert.ok(logs.includes('payment-gate: PAY-1: agent trail failed (Error: Jira comment failed (403))'), logs.join('\n'));
  const later = new FakeJira();
  await ask(store, later, asked, ACCOUNT);
  assert.equal(later.count(), 0, 'a comment Jira refused is not tried again that day: no answer waits for a failing Jira twice');

  const silent = new FakeJira();
  silent.silent = true;
  const started = Date.now();
  assert.deepEqual(await ask(store, silent, asked, 'agent-b', NOW, 50), plain);
  // Loose on purpose: a busy machine (a first run, an antivirus scan) must not fail it; without the time box this call never returns.
  assert.ok(Date.now() - started < 5_000, `${Date.now() - started} ms`);
  assert.ok(logs.includes('payment-gate: PAY-1: agent trail: no answer in 50 ms, can-pay answered without it'), logs.join('\n'));
  // Jira failing after the time box: logged when it comes, never an unhandled error.
  const late = new FakeJira();
  late.failAfterMs = 100;
  assert.deepEqual(await ask(store, late, asked, 'agent-e', NOW, 20), plain);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(logs.includes('payment-gate: PAY-1: agent trail failed (Error: Jira comment failed (504))'), logs.join('\n'));

  class BrokenStore extends MemoryStore { async markAgentTrail(): Promise<boolean> { throw new Error('storage is down'); } }
  const broken = await acmeOnHold(new BrokenStore());
  assert.deepEqual(await ask(broken.store, broken.jira, asked, ACCOUNT), plain);
  assert.equal(broken.jira.count(), 0);
  assert.ok(logs.includes('payment-gate: PAY-1: agent trail failed (Error: storage is down)'), logs.join('\n'));

  // The trail only reads the answer, and even a malformed one never makes it throw.
  const answer = await canPayTool(store, canPayInput(asked), 'agent-c', NOW);
  const before = structuredClone(answer);
  await agentTrail(store, new FakeJira(), canPayInput(asked), 'agent-c', answer, NOW);
  assert.deepEqual(answer, before);
  await assert.doesNotReject(agentTrail(store, new FakeJira(), canPayInput(asked), 'agent-d', undefined as never, NOW));
});

test('no full IBAN reaches the comment: not the account asked, however written, nor the account on file, nor one the agent wrote into the invoice', async () => {
  const { store, jira } = await acmeOnHold();
  const blue = v('V-BLUE').verifiedIban;
  const grouped = (iban: string) => iban.replace(/(.{4})/g, '$1 ').trim();
  await ask(store, jira, { vendorId: 'V-ACME', iban: grouped(FRAUD).toLowerCase(), amount: 48_250, invoice: `pay to ${grouped(blue)}` }, ACCOUNT);
  await ask(store, jira, { vendorId: 'V-ACME', iban: v('V-ACME').verifiedIban, amount: 1 }, 'agent-b');
  const all = jira.texts('PAY-1').join('\n');
  assert.equal(jira.texts('PAY-1').length, 2);
  for (const iban of [FRAUD, v('V-ACME').verifiedIban, blue]) {
    assert.ok(!normalizeIban(all).includes(normalizeIban(iban)), `${maskIban(iban)} appears in full`);
  }
  assert.ok(all.includes(`to ${maskIban(FRAUD)} for invoice PAY TO ${maskIban(blue)}.`), all);
  assert.ok(all.includes(`to ${maskIban(v('V-ACME').verifiedIban)}.`), all);
});

test('the Forge entry point answers first, then adds the trail with the same call, and returns that answer', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.match(src, /const answer = await canPayTool\(store, canPayInput\(payload\), agentAccount\(context\)\);\n(?:\s*\/\/[^\n]*\n)*\s*await agentTrail\(store, jira, canPayInput\(payload\), agentAccount\(context\), answer\);\n\s*return answer;/);
});

// The real store needs the Forge SDK (npm install); without it this test is skipped.
const kvsSdk = await import('@forge/kvs').then(() => true, () => false);
test('the real store: one marker per agent, issue and UTC day, written with FAIL_IF_EXISTS and a 48-hour TTL; of two calls at once, only one gets true', { skip: kvsSdk ? false : 'needs npm install (@forge/kvs)' }, async () => {
  const { KvsStore } = await import('../src/forge/kvs-store.ts');
  const kv = new Map<string, unknown>();
  const sets: { key: string; value: unknown; options?: unknown }[] = [];
  let hold: Promise<void> | undefined;   // while set, every read waits for it: two calls at once
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const g = globalThis as unknown as { __forge_fetch__?: unknown };
  const before = g.__forge_fetch__;
  g.__forge_fetch__ = async (_meta: unknown, path: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    if (path === '/api/v1/get') {
      if (hold) await hold;
      return kv.has(body.key) ? json({ key: body.key, value: kv.get(body.key) }) : json({ code: 'KEY_NOT_FOUND', message: 'Key not found' }, 404);
    }
    if (path === '/api/v1/set') {
      sets.push(body);
      if (body.options?.keyPolicy === 'FAIL_IF_EXISTS' && kv.has(body.key)) return json({ code: 'KEY_ALREADY_EXISTS', message: 'Key already exists' }, 409);
      kv.set(body.key, body.value);
      return new Response(null, { status: 204 });
    }
    return json({ code: 'UNEXPECTED', message: path }, 500);
  };
  try {
    const store = new KvsStore();
    assert.equal(await store.markAgentTrail(ACCOUNT, 'PAY-1', '2026-12-16'), true);
    assert.equal(await store.markAgentTrail(ACCOUNT, 'PAY-1', '2026-12-16'), false, 'the second time it is read, and nothing is written');
    assert.deepEqual(sets, [{ key: `agent-trail:2026-12-16:PAY-1:${ACCOUNT}`, value: '2026-12-16', options: { ttl: { value: 172_800, unit: 'SECONDS' }, keyPolicy: 'FAIL_IF_EXISTS' } }]);
    assert.equal(await store.markAgentTrail(ACCOUNT, 'PAY-1', '2026-12-17'), true, 'another day');
    assert.equal(await store.markAgentTrail(UNKNOWN_AGENT, 'PAY-1', '2026-12-16'), true, 'another agent');
    assert.equal(await store.markAgentTrail('an id * Forge keys refuse', 'PAY-1', '2026-12-16'), true);
    assert.match(sets.at(-1)!.key, /^agent-trail:[0-9a-f]{64}$/, 'hashed, never a crash');

    let open!: () => void;
    hold = new Promise<void>((r) => { open = r; });
    const race = Promise.allSettled([store.markAgentTrail(ACCOUNT, 'PAY-2', '2026-12-16'), store.markAgentTrail(ACCOUNT, 'PAY-2', '2026-12-16')]);
    hold = undefined;
    open();
    const results = await race;
    assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected'], 'both read "not there"; only one write passes');
    assert.ok(results.some((r) => r.status === 'fulfilled' && r.value === true));
  } finally {
    g.__forge_fetch__ = before;
  }
});
