// The fresh-eyes review of 10-dec, one test per finding: the sender of a ticket, the app's comments in
// Jira Service Management, a late "created" event, the suggestion made once, a phone number on one line,
// a ticket the app took in that it never closes, and a hold refused at the last moment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import type { Note } from '../src/forge/issue-notes.ts';
import { STATUS_PROP, SUGGEST_PROP } from '../src/forge/issue-notes.ts';
import { commentBody, pickDoneTransition } from '../src/forge/adf.ts';
import { draftFromText } from '../src/core/request-draft.ts';
import { appIssue, issueView, onIssueCreatedFor, recordStepFor, reportFromIssue, setupSite } from '../src/forge/site.ts';
import { canPayTool } from '../src/forge/handlers.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';
import { makeIban } from '../src/core/iban.ts';

const NOW = '2026-12-10T10:00:00Z';
const LATER = '2026-12-10T10:05:00Z';
const ACCOUNT = '712020:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const LUMA_NEW = 'GB82 WEST 1234 5698 7654 32';

// Business email compromise as it reaches the service desk: the email comes from a look-alike domain
// (the ticket's reporter), and its signature copies the real supplier's address. No "From:" line.
const BEC = [
  'Change of bank details',
  'Hello, after an audit our bank account changed. Please pay the open invoice to the new account today.',
  `New IBAN: ${LUMA_NEW}`,
  'Kind regards,',
  'Luma Print, accounts',
  'accounts@lumaprint.example',
].join('\n');

// The same fraud forwarded by a clerk: the forwarded header gives the real sender.
const FORWARDED = [
  'Fw: Change of bank details',
  '---------- Forwarded message ---------',
  'From: Luma Print Accounts <accounts@lumaprint-billing.example>',
  'Please pay the open invoice to the new account today.',
  `New IBAN: ${LUMA_NEW}`,
  'Luma Print, accounts@lumaprint.example',
].join('\n');

class FakeJira implements JiraPort {
  issues = new Map<string, { text: string; props: Record<string, unknown>; comments: Note[]; done: boolean }>();
  project: ProjectRef = { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' };
  async findProject() { return this.project; }
  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[] }) {
    const key = `${input.project.key}-${this.issues.size + 1}`;
    this.issues.set(key, { text: `${input.summary}\n${input.description.join('\n')}`, props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])), comments: [], done: false });
    return key;
  }
  /** A ticket that did not come from the app: an email to the service desk, or one typed by hand. */
  ticket(text: string) {
    const key = `SD-${this.issues.size + 1}`;
    this.issues.set(key, { text, props: {}, comments: [], done: false });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) { this.issues.get(k)!.props[prop] = structuredClone(value); }
  async isAdmin() { return true; }
  async addComment(k: string, note: Note) { this.issues.get(k)!.comments.push(structuredClone(note)); }
  async closeIssue(k: string) { this.issues.get(k)!.done = true; return true; }
  async isClosed(k: string) { return this.issues.get(k)?.done === true; }
  async getIssueText(k: string) { return this.issues.get(k)?.text; }
}

const plain = (n: Note) => n.map((p) => p.map((x) => (typeof x === 'string' ? x : '@')).join('')).join('\n');

/** "Set up demo", then the trigger for every issue Jira created, as on a real site. */
async function demoSite() {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await setupSite(store, jira, NOW);
  if (!r.ok) throw new Error('setup failed');
  for (const k of r.created) await onIssueCreatedFor(store, jira, k, 'app-user', NOW);
  return { store, jira, issues: r.issues };
}

const form = (over: Record<string, unknown> = {}) => ({
  vendorId: 'V-LUMA', newIban: LUMA_NEW, senderEmail: 'accounts@lumaprint-billing.example',
  message: 'Please pay the open invoice to the new account today.', vopResult: 'not_available' as const, ...over,
});

async function reject(store: MemoryStore, jira: FakeJira, key: string) {
  const v = await issueView(store, jira, key, ACCOUNT, 'demo-treasury');
  if (v.kind !== 'change') return assert.fail(`${key}: not a change`);
  const no = v.model.actions.find((a) => a.label === 'Supplier did NOT ask for this change')!;
  assert.equal((await recordStepFor(store, jira, key, no.step, ACCOUNT, NOW, 'demo-treasury')).ok, true);
}

/** Each demo persona in turn presses the first button that moves the change forward. */
async function verify(store: MemoryStore, jira: FakeJira, key: string) {
  for (let round = 0; round < 6; round++) {
    for (const persona of ['demo-treasury', 'demo-owner', 'demo-controller', 'demo-cfo']) {
      const v = await issueView(store, jira, key, ACCOUNT, persona);
      if (v.kind !== 'change' || !v.model.actions.length) continue;
      const go = v.model.actions.find((a) => /^(Supplier confirmed|I expected|Approve)/.test(a.label));
      if (go) assert.equal((await recordStepFor(store, jira, key, go.step, ACCOUNT, NOW, persona)).ok, true);
    }
  }
}

test('a ticket\'s sender comes only from a "From:" line, never from a signature a fraudster can copy', async () => {
  const d = draftFromText(BEC, VENDORS);
  assert.equal(d.vendorId, 'V-LUMA', 'the supplier is still found by its name');
  assert.equal(d.senderEmail, undefined, 'the real address in the signature is not taken as the sender');
  assert.doesNotMatch(d.supplierWhy ?? '', /sent from/);
  assert.match(d.senderWhy, /no "From:" line: type the address the email came from/);

  // The person types the address the email really came from, as the ticket shows its reporter.
  const store = new MemoryStore();
  const jira = new FakeJira();
  assert.ok((await setupSite(store, jira, NOW)).ok);
  const key = jira.ticket(BEC);
  const blank = await reportFromIssue(store, jira, key, form({ senderEmail: d.senderEmail ?? '' }), ACCOUNT, NOW);
  assert.match((blank as { message: string }).message, /Write the email address the request came from/);
  assert.equal((await reportFromIssue(store, jira, key, form(), ACCOUNT, NOW)).ok, true);
  const p = (await store.getVendor('V-LUMA'))!.pending!;
  assert.ok(p.signals.some((s) => s.code === 'LOOKALIKE_DOMAIN'), 'the look-alike domain is a warning sign');
  assert.ok(p.requirements.approvals >= 2, 'elevated risk: two approvals');

  // A forwarded email: the "From:" line at the start of a line is the sender (also "De:" and quoted).
  assert.equal(draftFromText(FORWARDED, VENDORS).senderEmail, 'accounts@lumaprint-billing.example');
  assert.equal(draftFromText(`RV: Cambio de cuenta\nDe: Luma Print <accounts@lumaprint-billing.example>\nIBAN ${LUMA_NEW}`, VENDORS).senderEmail, 'accounts@lumaprint-billing.example');
  assert.equal(draftFromText(`> Begin forwarded message:\n> From: accounts@lumaprint-billing.example\nIBAN ${LUMA_NEW}`, VENDORS).senderEmail, 'accounts@lumaprint-billing.example');
  // "from:" in the middle of a sentence is not a header.
  assert.equal(draftFromText(`Our new details, sent from: accounts@lumaprint.example. IBAN ${LUMA_NEW}`, VENDORS).senderEmail, undefined);
});

test('a phone number stops at the end of its line', () => {
  const d = draftFromText(`Luma Print: new IBAN ${LUMA_NEW}\nTel +34 912 345 678\n2 invoices are open.`, VENDORS);
  assert.equal(d.phoneInRequest, '+34 912 345 678');
});

test('two accounts that are not on file: none is guessed; the form lists both and the comment names both, masked', async () => {
  // Second review (10-dec): dropping the draft here made the ticket silent, and the panel said there
  // was nothing to check. Now the person picks the account; the app still guesses none.
  const other = makeIban('DE', '999900029900000077');
  const text = `Luma Print invoice 2026-118. Pay to ${LUMA_NEW} or to ${other}.`;
  const d = draftFromText(text, VENDORS);
  assert.equal(d.newIban, undefined);
  assert.equal(d.otherIbans?.length, 2);
  const { store, jira } = await demoSite();
  const key = jira.ticket(text);
  await onIssueCreatedFor(store, jira, key, 'someone', NOW);
  assert.deepEqual(jira.issues.get(key)!.props[SUGGEST_PROP], { supplier: 'Luma Print S.r.l. (demo)' });
  const said = plain(jira.issues.get(key)!.comments[0]);
  assert.match(said, /2 accounts for Luma Print S\.r\.l\. \(demo\) that are not on file/);
  assert.doesNotMatch(said, /WEST 1234 5698|999900029900000077/, 'masked: never a full account in a comment');
  const v = await issueView(store, jira, key, ACCOUNT);
  assert.ok(v.kind === 'none' && v.draft && !v.draft.newIban && v.draft.otherIbans?.length === 2);
});

test('the suggestion on a ticket is not made again when Jira sends its event a second time', async () => {
  const { store, jira } = await demoSite();
  const key = jira.ticket(FORWARDED);
  await onIssueCreatedFor(store, jira, key, 'someone', NOW);
  await onIssueCreatedFor(store, jira, key, 'someone', LATER);
  assert.deepEqual(jira.issues.get(key)!.props[SUGGEST_PROP], { supplier: 'Luma Print S.r.l. (demo)' });
  assert.equal(jira.issues.get(key)!.comments.length, 1);
});

test('the comment body marks the app\'s comments internal (Jira Service Management), and a change never ends as "Cancel request"', () => {
  const body = commentBody([['Payment Gate: a note.']]);
  assert.deepEqual(body.properties, [{ key: 'sd.public.comment', value: { internal: true } }]);
  assert.equal(body.body.type, 'doc');
  const done = { statusCategory: { key: 'done' } };
  const t = (id: string, name: string, to = done) => ({ id, name, to });
  assert.equal(pickDoneTransition([t('1', 'Start', { statusCategory: { key: 'indeterminate' } }), t('2', 'Done')])?.id, '2');
  assert.equal(pickDoneTransition([t('1', 'Cancel request'), t('2', 'Resolve this issue')])?.id, '2');
  assert.equal(pickDoneTransition([t('1', 'Decline'), t('2', 'Close')])?.id, '2');
  assert.equal(pickDoneTransition([t('1', 'Cancel request')]), undefined);
  assert.equal(pickDoneTransition(undefined), undefined);
});

test('a late "created" event for a change already rejected or verified changes nothing', async () => {
  const { store, jira, issues } = await demoSite();
  // Rejected: the fraud account stays blocked, and the supplier does not go back on hold.
  const fraud = issues['CR-1'];
  const cr1 = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req;
  await reject(store, jira, fraud);
  const before = jira.issues.get(fraud)!.comments.length;
  const late = await onIssueCreatedFor(store, jira, fraud, 'app-user', LATER);
  assert.equal(late.ok, false);
  assert.equal((await store.getVendor(cr1.vendorId))!.pending, undefined);
  assert.equal(jira.issues.get(fraud)!.comments.length, before, 'no new comment on the closed issue');
  assert.equal((jira.issues.get(fraud)!.props[STATUS_PROP] as { state: string }).state, 'REJECTED');
  assert.equal((await canPayTool(store, { vendorId: cr1.vendorId, iban: cr1.newIban, amount: 100 }, 'claude-agent')).decision, 'BLOCK');

  // Verified: the new account is payable and stays so.
  const routine = issues['CR-3'];
  const cr3 = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-3')!.req;
  await verify(store, jira, routine);
  assert.equal((jira.issues.get(routine)!.props[STATUS_PROP] as { state: string }).state, 'VERIFIED');
  const after = jira.issues.get(routine)!.comments.length;
  await onIssueCreatedFor(store, jira, routine, 'app-user', LATER);
  assert.equal((await store.getVendor(cr3.vendorId))!.pending, undefined);
  assert.equal(jira.issues.get(routine)!.comments.length, after);
  assert.equal((await canPayTool(store, { vendorId: cr3.vendorId, iban: cr3.newIban, amount: 100 }, 'claude-agent')).decision, 'PAY');
});

test('a ticket the app took in is never moved to Done; an issue the app made is', async () => {
  const { store, jira, issues } = await demoSite();
  const key = jira.ticket(FORWARDED);
  assert.equal((await reportFromIssue(store, jira, key, form(), ACCOUNT, NOW)).ok, true);
  await reject(store, jira, key);
  assert.equal(jira.issues.get(key)!.done, false, 'the service desk ticket stays where the team left it');
  const last = plain(jira.issues.get(key)!.comments.at(-1)!);
  assert.match(last, /REJECTED/);
  assert.doesNotMatch(last, /moved this issue to Done/);
  assert.equal((jira.issues.get(key)!.props[STATUS_PROP] as { state: string }).state, 'REJECTED');

  await reject(store, jira, issues['CR-1']);
  assert.equal(jira.issues.get(issues['CR-1'])!.done, true, 'the demo issue the app made goes to Done');
});

test('a hold refused at the last moment leaves the ticket as it was, to be logged later', async () => {
  const { store, jira } = await demoSite();
  const first = jira.ticket(FORWARDED);
  assert.equal((await reportFromIssue(store, jira, first, form(), ACCOUNT, NOW)).ok, true);
  // A second ticket passes the form's check just before the first change is written (a race).
  const key = jira.ticket(FORWARDED);
  const racing = Object.create(store) as MemoryStore;
  let once = true;
  racing.getVendor = async (id: string) => {
    const r = await store.getVendor(id);
    if (once && r) { once = false; return { ...r, pending: undefined }; }
    return r;
  };
  const r = await reportFromIssue(racing, jira, key, form(), ACCOUNT, NOW);
  assert.equal(r.ok, false);
  assert.match((r as { message: string }).message, /already has an open bank-detail change/);
  assert.equal((await appIssue(store, jira, key)).kind, 'none', 'the ticket is not taken in');
  assert.equal(jira.issues.get(key)!.comments.length, 0);
  assert.equal(jira.issues.get(key)!.props[STATUS_PROP], undefined);

  // Once the first change is finished, the same ticket can be logged.
  await reject(store, jira, first);
  assert.equal((await reportFromIssue(store, jira, key, form(), ACCOUNT, NOW)).ok, true);
});
