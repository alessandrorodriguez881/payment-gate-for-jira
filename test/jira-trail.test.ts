// The trail on the Jira issue (8-dec; mid-term AI review: "it creates a Task that never changes status or gets
// a comment"). The gate comments when a supplier goes on hold and at every step, keeps a searchable
// status on the issue, moves it to Done when the change is verified or rejected, and never lets Jira's
// refusal undo or block a step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import type { Note } from '../src/forge/issue-notes.ts';
import { STATUS_PROP } from '../src/forge/issue-notes.ts';
import { issueView, onIssueCreatedFor, recordStepFor, reportChange, setupSite } from '../src/forge/site.ts';
import { canPayTool } from '../src/forge/handlers.ts';
import { CHANGE_REQUESTS } from '../src/core/demo-data.ts';
import { makeIban } from '../src/core/iban.ts';

const NOW = '2026-12-08T10:00:00Z';
const ACCOUNT = '712020:3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';   // an Atlassian account id: a mention, not a name

class FakeJira implements JiraPort {
  issues = new Map<string, { summary: string; props: Record<string, unknown>; comments: Note[]; done: boolean }>();
  project: ProjectRef = { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' };
  hasDoneTransition = true;
  failComments = false;
  failClose = false;
  async findProject() { return this.project; }
  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[] }) {
    const key = `${input.project.key}-${this.issues.size + 1}`;
    this.issues.set(key, { summary: input.summary, props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])), comments: [], done: false });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) { this.issues.get(k)!.props[prop] = structuredClone(value); }
  async isAdmin() { return true; }
  async addComment(k: string, note: Note) {
    if (this.failComments) throw new Error('Jira comment failed (403)');
    this.issues.get(k)!.comments.push(structuredClone(note));
  }
  async closeIssue(k: string) {
    if (this.failClose) throw new Error('Jira transition failed (400)');
    if (!this.hasDoneTransition) return false;
    this.issues.get(k)!.done = true;
    return true;
  }
  async isClosed(k: string) { return this.issues.get(k)?.done === true; }
}

const text = (note: Note) => note.map((p) => p.map((x) => (typeof x === 'string' ? x : `@${x.mention}`)).join('')).join('\n');
const comments = (jira: FakeJira, k: string) => jira.issues.get(k)!.comments.map(text);

/** Set up demo, then let "the trigger" run for every issue Jira created, as on a real site. */
async function demoSite(jira = new FakeJira()) {
  const store = new MemoryStore();
  const r = await setupSite(store, jira, NOW);
  assert.ok(r.ok);
  if (!r.ok) throw new Error('setup failed');
  for (const k of r.created) await onIssueCreatedFor(store, jira, k, 'app-user', NOW);
  return { store, jira, issues: r.issues };
}

/** Each demo persona in turn presses the first button that moves the change forward. */
async function verify(store: MemoryStore, jira: FakeJira, key: string) {
  for (let round = 0; round < 6; round++) {
    for (const persona of ['demo-treasury', 'demo-owner', 'demo-controller', 'demo-cfo']) {
      const v = await issueView(store, jira, key, ACCOUNT, persona);
      if (v.kind !== 'change') return;
      const go = v.model.actions.find((a) => /^(Supplier confirmed|I expected|Approve)/.test(a.label));
      if (go) assert.equal((await recordStepFor(store, jira, key, go.step, ACCOUNT, NOW, persona)).ok, true);
    }
  }
}

test('"Set up demo": each request issue says in a comment that the supplier is on hold, why, and what is missing', async () => {
  const { jira, issues } = await demoSite();
  for (const id of ['CR-1', 'CR-2', 'CR-3']) {
    const c = comments(jira, issues[id]);
    assert.equal(c.length, 1, `${id}: one comment, even after Jira's "created" event`);
    assert.match(c[0], /^Payment Gate: .+ is ON HOLD \((standard|elevated) risk\)/);
    assert.match(c[0], /Logged by AP clerk \(demo persona\)/);
    assert.match(c[0], /To verify: Call-back to the phone number on file/);
    const req = CHANGE_REQUESTS.find((x) => x.req.id === id)!.req;
    assert.ok(!c[0].includes(req.newIban), 'the full new IBAN never goes into a comment');
  }
  const acme = comments(jira, issues['CR-1'])[0];
  assert.match(acme, /elevated risk/);
  assert.match(acme, /Warning signs:\n• .+\(AP-POL-07 §/, 'each warning sign with its policy rule');
  assert.equal(comments(jira, issues.RUN).length, 0, 'the payment run gets no hold comment');
});

test('the issue carries a searchable status next to the marker: ON_HOLD, the supplier and the risk', async () => {
  const { jira, issues } = await demoSite();
  assert.deepEqual(jira.issues.get(issues['CR-1'])!.props[STATUS_PROP], { state: 'ON_HOLD', supplier: 'Acme Supplies S.L. (demo)', risk: 'elevated' });
});

test('every step gets its comment, by name or as a mention; once verified, the issue moves to Done and says so', async () => {
  const { store, jira, issues } = await demoSite();
  const key = issues['CR-3'];   // Nordlicht: the routine, legitimate change
  await verify(store, jira, key);
  assert.equal((await store.getVendor('V-NORD'))?.pending, undefined, 'the change is no longer open');
  const c = comments(jira, key);
  assert.match(c[1], /^Payment Gate: Call-back on the number on file: the supplier confirmed the change\. Recorded by Treasury \(demo persona\)\.\nStill ON HOLD/);
  assert.match(c.at(-1)!, /VERIFIED: .+ is now the account on file/);
  assert.match(c.at(-1)!, /The gate moved this issue to Done\./);
  assert.equal(c.filter((x) => /VERIFIED/.test(x)).length, 1);
  assert.equal(jira.issues.get(key)!.done, true);
  assert.equal((jira.issues.get(key)!.props[STATUS_PROP] as { state: string }).state, 'VERIFIED');
  const nord = (await store.getVendor('V-NORD'))!.vendor;
  const pay = await canPayTool(store, { vendorId: 'V-NORD', iban: nord.verifiedIban, amount: 1_000 }, 'claude-agent');
  assert.equal(pay.decision, 'PAY', 'the comment says what the gate now does');
});

test('a person who is not a demo persona is mentioned, not named', async () => {
  const store = new MemoryStore();
  const jira = new FakeJira();
  await setupSite(store, jira, NOW);
  const rc = await reportChange(store, jira, {
    vendorId: 'V-LUMA', newIban: 'GB82 WEST 1234 5698 7654 32', senderEmail: 'accounts@lumaprint-billing.example',
    message: 'Urgent: after an audit our bank account changed. Please pay the open invoice to the new account today.',
  }, ACCOUNT, NOW);
  assert.ok(rc.ok && rc.issueKey);
  await onIssueCreatedFor(store, jira, rc.issueKey!, ACCOUNT, NOW);   // Jira's event, after the form
  const c = jira.issues.get(rc.issueKey!)!.comments;
  assert.equal(c.length, 1, 'the form and the trigger together write one hold comment');
  assert.ok(c[0][0].some((x) => typeof x !== 'string' && x.mention === ACCOUNT), 'the requester is a mention');
});

test('a rejected change: the comment gives the reason, the account is blocked and the issue moves to Done', async () => {
  const { store, jira, issues } = await demoSite();
  const key = issues['CR-1'];
  const v = await issueView(store, jira, key, ACCOUNT, 'demo-treasury');
  if (v.kind !== 'change') return assert.fail();
  const no = v.model.actions.find((a) => a.label === 'Supplier did NOT ask for this change')!;
  assert.equal((await recordStepFor(store, jira, key, no.step, ACCOUNT, NOW, 'demo-treasury')).ok, true);
  const last = comments(jira, key).at(-1)!;
  assert.match(last, /did NOT ask for this change/);
  assert.match(last, /REJECTED: The supplier, called on the number on file, did not confirm the change\. .+ is blocked for this supplier/);
  assert.equal(jira.issues.get(key)!.done, true);
  assert.equal((jira.issues.get(key)!.props[STATUS_PROP] as { state: string }).state, 'REJECTED');
});

test('a workflow without a "done" transition: the issue stays open and the comment does not claim it moved', async () => {
  const jira = new FakeJira();
  jira.hasDoneTransition = false;
  const { store, issues } = await demoSite(jira);
  await verify(store, jira, issues['CR-3']);
  const last = comments(jira, issues['CR-3']).at(-1)!;
  assert.match(last, /VERIFIED/);
  assert.doesNotMatch(last, /moved this issue to Done/);
});

test('Jira refusing comments or the transition never undoes or blocks a step', async () => {
  const jira = new FakeJira();
  const { store, issues } = await demoSite(jira);
  jira.failComments = true;
  jira.failClose = true;
  await verify(store, jira, issues['CR-3']);
  assert.equal((await store.getVendor('V-NORD'))?.pending, undefined, 'verified anyway');
  assert.equal(jira.issues.get(issues['CR-3'])!.done, false);
});

test('a second change from an integration while one is open: the new issue says it was not applied', async () => {
  const { store, jira } = await demoSite();
  const key = await jira.createIssue({
    project: jira.project, summary: 'Bank-detail change: Acme (from the service desk)', description: [],
    properties: [{ key: 'payment-gate-request', value: { id: 'CR-X', vendorId: 'V-ACME', newIban: makeIban('LT', '9999900000000999'), senderEmail: 'billing@acme-supplies.example', receivedAt: NOW, message: 'New account, please.' } }],
  });
  await onIssueCreatedFor(store, jira, key, ACCOUNT, NOW);
  const c = comments(jira, key);
  assert.equal(c.length, 1);
  assert.match(c[0], /^Payment Gate: not applied\. Acme Supplies S\.L\. \(demo\) already has an open bank-detail change/);
  assert.equal((jira.issues.get(key)!.props[STATUS_PROP] as { state: string }).state, 'NOT_APPLIED');
});

test('"Set up demo" again: a closed demo issue stays as history and a new one is made; open ones are reused', async () => {
  const { store, jira, issues } = await demoSite();
  await verify(store, jira, issues['CR-3']);
  const before = jira.issues.size;
  const again = await setupSite(store, jira, NOW);
  assert.ok(again.ok);
  if (!again.ok) return;
  assert.equal(again.created.length, 1, 'only the closed request gets a new issue');
  assert.notEqual(again.issues['CR-3'], issues['CR-3']);
  assert.equal(again.issues['CR-1'], issues['CR-1'], 'an open demo issue is reused');
  assert.equal(jira.issues.size, before + 1);
  assert.equal((await store.getVendor('V-NORD'))?.pending?.issueKey, again.issues['CR-3']);
  assert.match(comments(jira, issues['CR-1']).at(-1)!, /is ON HOLD/, 'the reused issue says it is on hold again');
});
