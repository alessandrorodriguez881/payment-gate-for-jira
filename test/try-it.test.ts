// "Try it in 60 seconds" (11-dec; AI review of 10-dec: a judge should not have to paste anything). One button
// sets up the demo and forwards the README's fraud email to Jira as an ordinary ticket. The app only
// creates the ticket: its own trigger then treats it like a ticket a person made, and nothing is held
// until a person logs it. "Set up demo" also leaves a little work history that names two demo suppliers,
// so the panel's "What the team knows" has something to show on a brand-new site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { IssueHit, JiraPort, ProjectRef } from '../src/forge/jira.ts';
import type { Note } from '../src/forge/issue-notes.ts';
import { STATUS_PROP, SUGGEST_PROP } from '../src/forge/issue-notes.ts';
import { DEMO_HISTORY, TRY_IT_TICKET, appIssue, issueView, onIssueCreatedFor, reportFromIssue, samplePaymentFile, setupSite, tryItSite } from '../src/forge/site.ts';
import { canPayTool, checkPaymentFile } from '../src/forge/handlers.ts';
import { normalizeIban } from '../src/core/iban.ts';

const NOW = '2026-12-11T09:00:00Z';
const JUDGE = '712020:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const LUMA_NEW = normalizeIban('GB82 WEST 1234 5698 7654 32');

type Made = { text: string; props: Record<string, unknown>; comments: Note[]; assignee?: string };

class FakeJira implements JiraPort {
  issues = new Map<string, Made>();
  project: ProjectRef = { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' };
  failSummary?: string;   // createIssue refuses an issue with this summary
  async findProject() { return this.project; }
  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[]; assignee?: string }) {
    if (input.summary === this.failSummary) throw new Error('400 Bad Request');
    const key = `${input.project.key}-${this.issues.size + 1}`;
    this.issues.set(key, {
      text: `${input.summary}\n${input.description.join('\n')}`, assignee: input.assignee,
      props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])), comments: [],
    });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) { this.issues.get(k)!.props[prop] = structuredClone(value); }
  async isAdmin() { return true; }
  async addComment(k: string, note: Note) { this.issues.get(k)!.comments.push(note); }
  async getIssueText(k: string) { return this.issues.get(k)?.text; }
  searchIssues?: (jql: string, max: number) => Promise<IssueHit[]>;
}

const plain = (n: Note) => n.map((p) => p.map((x) => (typeof x === 'string' ? x : '@')).join('')).join('\n');

async function tryIt() {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await tryItSite(store, jira, NOW, undefined, JUDGE);
  assert.ok(r.ok);
  if (!r.ok || !('ticket' in r) || !r.ticket) throw new Error('no ticket');
  return { store, jira, r, ticket: r.ticket };
}

test('"Try it" sets up the demo and creates one ordinary ticket: the email, as a clerk forwards it', async () => {
  const { store, jira, r, ticket } = await tryIt();
  assert.equal(r.project, 'PAY');
  const t = jira.issues.get(ticket)!;
  assert.ok(t.text.startsWith(`${TRY_IT_TICKET.summary}\n`));
  assert.match(t.text, /From: Luma Print Accounts <accounts@lumaprint-billing\.example>/);
  assert.match(t.text, /Invented demo data/, 'the ticket says it is invented');
  assert.deepEqual(t.props, {}, 'no app data on it: to the gate it is a ticket like any other');
  assert.equal(t.assignee, undefined);
  assert.equal((await appIssue(store, jira, ticket)).kind, 'none');
  assert.equal((await store.getVendor('V-LUMA'))!.pending, undefined, 'nothing is held until a person logs it');
});

test('the trigger then comments on the ticket, and the panel offers the request filled in from the email', async () => {
  const { store, jira, ticket } = await tryIt();
  const r = await onIssueCreatedFor(store, jira, ticket, 'app-account', NOW);
  assert.equal(r.ok, false);
  const comments = jira.issues.get(ticket)!.comments.map(plain);
  assert.equal(comments.length, 1);
  assert.match(comments[0], /Luma Print S\.r\.l\. \(demo\)/);
  assert.match(comments[0], /Nothing is held yet/);
  assert.deepEqual(jira.issues.get(ticket)!.props[SUGGEST_PROP], { supplier: 'Luma Print S.r.l. (demo)' });
  const view = await issueView(store, jira, ticket, JUDGE);
  assert.equal(view.kind, 'none');
  if (view.kind !== 'none' || !view.draft) throw new Error('no draft');
  assert.equal(view.draft.vendorId, 'V-LUMA');
  assert.equal(view.draft.newIban, LUMA_NEW);
  assert.equal(view.draft.senderEmail, 'accounts@lumaprint-billing.example');
  assert.equal(view.draft.phoneInRequest, '+44 7700 900123');
});

test('logged by the judge with "No match": Luma is on hold with the 6 signs of the README, and an agent gets HOLD', async () => {
  const { store, jira, ticket } = await tryIt();
  await onIssueCreatedFor(store, jira, ticket, 'app-account', NOW);
  const view = await issueView(store, jira, ticket, JUDGE);
  if (view.kind !== 'none' || !view.draft) throw new Error('no draft');
  const d = view.draft;
  const r = await reportFromIssue(store, jira, ticket, {
    vendorId: d.vendorId!, newIban: d.newIban!, senderEmail: d.senderEmail!, message: d.message, phoneInRequest: d.phoneInRequest, vopResult: 'no_match',
  }, JUDGE, NOW);
  assert.equal(r.ok, true);
  if (!r.ok || r.view.kind !== 'change') throw new Error('not held');
  assert.equal(r.view.model.signals.length, 6);
  assert.deepEqual([...new Set(r.view.model.signals.map((s) => s.rule))].sort(), ['§2.1', '§2.2', '§2.3', '§2.4', '§2.5', '§2.6']);
  assert.equal(r.view.model.actions.length, 0, 'the judge logged it, so the judge gets no step to do');
  // docs/ROUTE.md, step 9: the panel says "Before any payment: 0 of 4 steps done".
  assert.deepEqual(r.view.model.steps.map((s) => s.done), [false, false, false, false]);
  assert.equal((jira.issues.get(ticket)!.props[STATUS_PROP] as { state: string }).state, 'ON_HOLD');
  const pay = await canPayTool(store, { vendorId: 'V-LUMA', iban: LUMA_NEW, amount: 3_150 }, 'claude-agent');
  assert.equal(pay.decision, 'HOLD');
  // The README's step 3: the sample file, checked after this, has Luma's line waiting too.
  const file = await checkPaymentFile(store, samplePaymentFile('pain.001'), JUDGE);
  assert.deepEqual(file.summary, { PAY: 1, HOLD: 3, BLOCK: 1, ESCALATE: 0 });
});

test('before the ticket is logged, the sample file gets 2 PAY, 2 HOLD and 1 BLOCK (step 6 of the full route in the README)', async () => {
  const { store } = await tryIt();
  const file = await checkPaymentFile(store, samplePaymentFile('pain.001'), JUDGE);
  assert.deepEqual(file.summary, { PAY: 2, HOLD: 2, BLOCK: 1, ESCALATE: 0 });
});

test('pressing it again resets the demo and makes a fresh ticket; the work history is not duplicated', async () => {
  const { store, jira, ticket } = await tryIt();
  await onIssueCreatedFor(store, jira, ticket, 'app-account', NOW);
  const before = jira.issues.size;
  const again = await tryItSite(store, jira, NOW, undefined, JUDGE);
  assert.ok(again.ok && 'ticket' in again && again.ticket && again.ticket !== ticket);
  assert.equal(jira.issues.size, before + 1, 'only the new ticket');
});

test('if Jira refuses the ticket, the demo is still ready and the page says how to make the ticket by hand', async () => {
  const store = new MemoryStore();
  const jira = new FakeJira();
  jira.failSummary = TRY_IT_TICKET.summary;
  const r = await tryItSite(store, jira, NOW, undefined, JUDGE);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.ok(!('ticket' in r) || !r.ticket);
  assert.match((r as { ticketError?: string }).ticketError ?? '', /demo is ready.*README/);
  assert.ok((await store.getVendor('V-ACME'))!.pending, 'the demo requests are on hold');
});

test('"Set up demo" leaves work history for two demo suppliers, assigned to the person who pressed it', async () => {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await setupSite(store, jira, NOW, undefined, JUDGE);
  assert.ok(r.ok);
  if (!r.ok) return;
  const map = await store.getDemoIssues();
  for (const h of DEMO_HISTORY) {
    const issue = jira.issues.get(map[h.id])!;
    assert.ok(issue, h.id);
    assert.equal(issue.assignee, JUDGE);
    assert.deepEqual(issue.props, {});
    assert.match(issue.text, /\(demo\)/);
    assert.equal((await appIssue(store, jira, map[h.id])).kind, 'none', 'the gate ignores it');
    // Its "created" event changes nothing: no account in it, so no comment and no suggestion.
    await onIssueCreatedFor(store, jira, map[h.id], 'app-account', NOW);
    assert.equal(issue.comments.length, 0);
    assert.equal(issue.props[SUGGEST_PROP], undefined);
  }
  assert.ok(DEMO_HISTORY.some((h) => h.summary.startsWith('Luma Print')) && DEMO_HISTORY.some((h) => h.summary.startsWith('Acme Supplies')));
  const again = await setupSite(store, jira, NOW, undefined, JUDGE);
  assert.ok(again.ok);
  if (again.ok) assert.ok(DEMO_HISTORY.every((h) => !again.created.includes(map[h.id])), 'reused, not made again');
});

test('the work history is optional: if Jira refuses it, "Set up demo" still works', async () => {
  const store = new MemoryStore();
  const jira = new FakeJira();
  jira.failSummary = DEMO_HISTORY[0].summary;
  const r = await setupSite(store, jira, NOW, undefined, JUDGE);
  assert.ok(r.ok);
  const map = await store.getDemoIssues();
  assert.equal(map[DEMO_HISTORY[0].id], undefined);
  assert.ok(map[DEMO_HISTORY[1].id]);
});

test('a reset after a logged "Try it" ticket: that ticket leaves the ON_HOLD search with one comment, and the demo requests stay held (12-dec)', async () => {
  const { store, jira, ticket } = await tryIt();
  await onIssueCreatedFor(store, jira, ticket, 'app-account', NOW);
  const view = await issueView(store, jira, ticket, JUDGE);
  if (view.kind !== 'none' || !view.draft) throw new Error('no draft');
  const d = view.draft;
  const logged = await reportFromIssue(store, jira, ticket, {
    vendorId: d.vendorId!, newIban: d.newIban!, senderEmail: d.senderEmail!, message: d.message, phoneInRequest: d.phoneInRequest, vopResult: 'no_match',
  }, JUDGE, NOW);
  assert.equal(logged.ok, true);
  const onHold = () => [...jira.issues].filter(([, m]) => (m.props[STATUS_PROP] as { state?: string } | undefined)?.state === 'ON_HOLD').map(([k]) => k);
  const searched: string[] = [];
  jira.searchIssues = async (jql: string) => { searched.push(jql); return onHold().map((key, i) => ({ id: String(i + 1), key, summary: '' })); };
  const before = jira.issues.get(ticket)!.comments.length;
  const r = await setupSite(store, jira, NOW, undefined, JUDGE);
  if (!r.ok) throw new Error('setup failed');
  assert.deepEqual(searched, ['paymentGateState = ON_HOLD ORDER BY key ASC']);
  assert.deepEqual(r.released, [ticket]);
  const t = jira.issues.get(ticket)!;
  assert.equal((t.props[STATUS_PROP] as { state: string }).state, 'NOT_APPLIED');
  assert.equal(t.comments.length, before + 1);
  assert.match(plain(t.comments[t.comments.length - 1]), /the demo was reset, so this change to Luma Print S\.r\.l\. \(demo\) is no longer on hold/);
  // It points to what works: the panel of a released ticket no longer offers to log it (execution review, 12-dec).
  assert.match(plain(t.comments[t.comments.length - 1]), /press "Try it in 60 seconds" on the app's page: it makes a fresh ticket/);
  assert.equal(onHold().length, 3, 'the three demo requests, held again by the reset');
  const again = await setupSite(store, jira, NOW, undefined, JUDGE);
  if (!again.ok) throw new Error('setup failed');
  assert.deepEqual(again.released, [], 'nothing stale the second time');
});

test('on a request the judge logged, the AP clerk persona is not offered: it did not log it (execution review, 12-dec)', async () => {
  const { store, jira, ticket } = await tryIt();
  await onIssueCreatedFor(store, jira, ticket, 'app-account', NOW);
  const view = await issueView(store, jira, ticket, JUDGE);
  if (view.kind !== 'none' || !view.draft) throw new Error('no draft');
  const d = view.draft;
  const form = { vendorId: d.vendorId!, newIban: d.newIban!, senderEmail: d.senderEmail!, message: d.message, phoneInRequest: d.phoneInRequest, vopResult: 'no_match' as const };
  const long = await reportFromIssue(store, jira, ticket, { ...form, senderEmail: `${'a'.repeat(250)}@x.example` }, JUDGE, NOW);
  assert.equal(long.ok, false, 'an address longer than 254 characters is refused');
  if (!long.ok) assert.match(long.message, /too long/);
  assert.equal((await reportFromIssue(store, jira, ticket, form, JUDGE, NOW)).ok, true);

  const mine = await issueView(store, jira, ticket, JUDGE);
  if (mine.kind !== 'change') throw new Error('no change view');
  assert.ok(!mine.personas.some((p) => p.id === 'demo-ap-clerk'), 'no "AP clerk (logged the request)" on a request the judge logged');
  assert.deepEqual(mine.model.actions, [], 'the judge logged it: no call-back and no approval for them');
  const asClerk = await issueView(store, jira, ticket, JUDGE, 'demo-ap-clerk');
  if (asClerk.kind !== 'change') throw new Error('no change view');
  assert.equal(asClerk.actingAs, undefined, 'a stale AP clerk choice falls back to the real account');
  assert.deepEqual(asClerk.model.actions, []);
  const asTreasury = await issueView(store, jira, ticket, JUDGE, 'demo-treasury');
  if (asTreasury.kind !== 'change') throw new Error('no change view');
  assert.ok(asTreasury.model.actions.some((a) => a.label === 'Supplier confirmed the change on the call-back'));
});

test('the only colleague who works with a supplier is not offered the call-back, so the change can still be confirmed or rejected (execution review, 12-dec)', async () => {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await setupSite(store, jira, NOW, undefined, JUDGE);
  if (!r.ok) throw new Error('setup failed');
  const key = (await store.getVendor('V-ACME'))!.pending!.issueKey;
  const asColleague = await issueView(store, jira, key, JUDGE, 'demo-owner');
  if (asColleague.kind !== 'change') throw new Error('no change view');
  const labels = asColleague.model.actions.map((a) => a.label);
  assert.ok(!labels.includes('Supplier confirmed the change on the call-back'), labels.join(' | '));
  assert.ok(labels.includes('I did not expect this change'), 'the colleague can still say no');
  assert.match(asColleague.model.steps[0].whyNot ?? '', /only colleague on file/);
  const asTreasury = await issueView(store, jira, key, JUDGE, 'demo-treasury');
  if (asTreasury.kind !== 'change') throw new Error('no change view');
  assert.ok(asTreasury.model.actions.some((a) => a.label === 'Supplier confirmed the change on the call-back'));
  const asClerk = await issueView(store, jira, key, JUDGE, 'demo-ap-clerk');
  if (asClerk.kind !== 'change') throw new Error('no change view');
  assert.ok(asClerk.personas.some((p) => p.id === 'demo-ap-clerk'), 'on the demo requests the AP clerk did log them');
  assert.equal(asClerk.actingAs, 'demo-ap-clerk');
});
