// What the team already knows about a supplier on hold (11-dec): the people who work with it and the
// related work, from a Jira search plus Teamwork Graph, behind ports with fakes. Ranking and reasons,
// the fallback (errors, empty answers, missing scopes, consent), a site with one user, the time box,
// no bank data sent, and the gate's decisions unchanged with it or without it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { IssueHit, JiraPort, ProjectRef } from '../src/forge/jira.ts';
import type { GraphPage, TeamworkGraphPort } from '../src/forge/teamwork-graph.ts';
import { accountsLine, CONTEXT_TIME_BOX_MS, maskAccounts, rankPeople, searchPhrase, supplierContext, supplierJql, type Activity } from '../src/forge/supplier-context.ts';
import { DEMO_HISTORY, issueView, recordStepFor, reportChange, sampleSupplierCsv, samplePaymentFile, setupSite, validateIssue } from '../src/forge/site.ts';
import { draftFromText } from '../src/core/request-draft.ts';
import { VENDORS } from '../src/core/demo-data.ts';
import { checkPaymentFile, importSuppliers, recordStep, toState } from '../src/forge/handlers.ts';
import { canPay, type Caller } from '../src/core/gate.ts';
import { makeIban, maskIban } from '../src/core/iban.ts';

const NOW = '2026-12-11T09:00:00Z';
const CLOUD = '11111111-2222-4333-8444-555555555555';
const acc = (n: number) => `712020:aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, '0')}`;
const [ALICE, BOB, CAROL, DAVE, ERIN, VIEWER] = [1, 2, 3, 4, 5, 6].map(acc);
const APP = '557058:f58131cb-b67d-43c7-b30d-6b58d40bd077';          // an app's account (Jira says accountType "app")
const CUSTOMER = 'qm:aaaaaaaa-1111-4222-8333-444444444444:5ad6d3581db05e2a66fa80b';   // a service-desk customer
const KITE_NEW = makeIban('NL', 'DEMO' + '0000000707');
const KITE_ON_FILE = makeIban('NL', 'DEMO' + '0000000606');
const issueAri = (id: string) => `ari:cloud:jira:${CLOUD}:issue/${id}`;
const PAGE1 = `ari:cloud:confluence:${CLOUD}:page/9001`;
const PAGE2 = `ari:cloud:confluence:${CLOUD}:page/9002`;
const person = (accountId: string) => ({ accountId, accountType: 'atlassian', active: true });
const consentError = () => Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' });

class FakeJira implements JiraPort {
  issues = new Map<string, { summary: string; props: Record<string, unknown> }>();
  project: ProjectRef = { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' };
  writes = 0;
  searches: string[] = [];
  hits: IssueHit[] | 'fail' | 'hang' | 'consent' = [];
  async findProject() { return this.project; }
  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[] }) {
    this.writes++;
    const key = `${input.project.key}-${this.issues.size + 1}`;
    this.issues.set(key, { summary: input.summary, props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])) });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) { this.writes++; this.issues.get(k)!.props[prop] = structuredClone(value); }
  async isAdmin() { return true; }
  async addComment() { this.writes++; }
  async closeIssue() { this.writes++; return true; }
  // An own property, so a test can take it away (a port from before 11-dec).
  searchIssues?: (jql: string, max: number) => Promise<IssueHit[]> = async (jql, max) => {
    this.searches.push(jql);
    if (this.hits === 'fail') throw new Error('Jira search failed (500)');
    if (this.hits === 'consent') throw consentError();
    if (this.hits === 'hang') return new Promise<IssueHit[]>(() => {});
    return structuredClone(this.hits).slice(0, max);
  };
}

/** The graph's fake: what it answers, and every ID it was given. */
class FakeGraph implements TeamworkGraphPort {
  sent: string[] = [];
  comments: Record<string, string[]> = {};
  pages: GraphPage[] = [];
  contributors: Record<string, string[]> = {};
  mode: 'ok' | 'fail' | 'empty' | 'hang' | 'consent' = 'ok';
  private answer<T>(value: T, empty: T): Promise<T> {
    if (this.mode === 'fail') return Promise.reject(new Error('Teamwork Graph comments failed (500)'));
    if (this.mode === 'consent') return Promise.reject(consentError());
    if (this.mode === 'hang') return new Promise<T>(() => {});
    return Promise.resolve(this.mode === 'empty' ? empty : value);
  }
  async commentAuthors(aris: string[]) {
    this.sent.push(...aris);
    return this.answer(Object.fromEntries(aris.map((a) => [a, this.comments[a] ?? []])), {});
  }
  async pagesOf(userAri: string) {
    this.sent.push(userAri);
    return this.answer(structuredClone(this.pages), []);
  }
  async pageContributors(aris: string[]) {
    this.sent.push(...aris);
    return this.answer(Object.fromEntries(aris.map((a) => [a, this.contributors[a] ?? []])), {});
  }
}

/** Issues that name Kite Freight, as Jira's search returns them; `key` is the request's own issue. */
const kiteHits = (key: string): IssueHit[] => [
  { id: '10011', key: 'SD-4', summary: `Kite Freight: invoice 7781 short delivery, pay ${KITE_NEW.replace(/(.{4})/g, '$1 ').trim()} instead`, updated: '2026-12-10T09:00:00.000+0100', assignee: person(ALICE), reporter: person(CAROL) },
  { id: '10012', key, summary: 'Bank-detail change: Kite Freight B.V. (demo)', updated: '2026-12-11T09:00:00.000+0000', reporter: { accountId: APP, accountType: 'app' } },
  { id: '10010', key: 'SD-3', summary: 'Kite Freight price list 2027', updated: '2026-12-05T10:00:00.000+0000', assignee: person(ALICE), reporter: { accountId: APP, accountType: 'app' } },
  { id: '10009', key: 'SD-2', summary: 'Kite Freight onboarding', updated: '2026-11-20T10:00:00.000+0000', reporter: { accountId: CUSTOMER, accountType: 'customer' } },
];

function kiteGraph() {
  const g = new FakeGraph();
  g.comments = { [issueAri('10011')]: [DAVE, APP, ALICE], [issueAri('10010')]: [DAVE], [issueAri('10009')]: [ERIN, CUSTOMER] };
  g.pages = [
    { id: PAGE1, title: 'Kite Freight supplier file', url: 'https://example.atlassian.net/wiki/spaces/AP/pages/9001', updatedAt: '2026-12-08T10:00:00.000Z' },
    { id: PAGE2, title: 'Team lunch menu', updatedAt: '2026-12-09T10:00:00.000Z' },
  ];
  g.contributors = { [PAGE1]: [ERIN, VIEWER, APP] };
  return g;
}

/**
 * Demo setup, then Kite Freight from the import tab (a supplier like a real one), with a bank-detail
 * change from an address not on file (elevated: it needs a colleague's confirmation), logged by Carol.
 */
async function kiteSite(owners: string[] = [], requester = CAROL) {
  const store = new MemoryStore();
  const jira = new FakeJira();
  assert.ok((await setupSite(store, jira, NOW)).ok);
  await importSuppliers(store, sampleSupplierCsv(), ALICE, NOW);
  if (owners.length) {
    const rec = (await store.getVendor('V-KITE'))!;
    rec.owners = owners;
    await store.putVendor(rec);
  }
  const rc = await reportChange(store, jira, {
    vendorId: 'V-KITE', newIban: KITE_NEW, senderEmail: 'accounts@kitefreight-billing.example', phoneInRequest: '+31 6 0000 0999',
    message: 'Urgent: our bank changed, please pay the open invoice to the new account today.',
  }, requester, NOW);
  assert.ok(rc.ok && rc.issueKey);
  return { store, jira, key: rc.issueKey! };
}

const ctxOf = (c: Awaited<ReturnType<typeof supplierContext>>) => {
  assert.equal(c.kind, 'context');
  if (c.kind !== 'context') throw new Error('no context');
  return c;
};
const line = (p: { who: { name?: string; accountId?: string }; you?: true; reason: string; note?: string }) =>
  `${p.you ? 'You' : p.who.accountId ?? p.who.name} · ${p.reason}${p.note ? ` · ${p.note}` : ''}`;

test('what is searched: the supplier\'s name without its legal form, never an account, a number or an address', () => {
  assert.equal(searchPhrase('Luma Print S.r.l. (demo)'), 'Luma Print');
  assert.equal(searchPhrase('Acme Supplies S.L. (demo)'), 'Acme Supplies');
  assert.equal(searchPhrase('Nordlicht Logistik GmbH (demo)'), 'Nordlicht Logistik');
  assert.equal(searchPhrase('Kite Freight B.V. (demo)'), 'Kite Freight');
  assert.equal(searchPhrase('Evil "Co" ES91 2100 0418 4502 0005 1332 ap@evil.example +34 600 000 000'), 'Evil Co');
  assert.equal(supplierJql('Kite Freight'), 'text ~ "\\"Kite Freight\\"" ORDER BY updated DESC');
  assert.equal(maskAccounts(`pay NL91 ABNA 0417 1643 00 today`), `pay ${maskIban('NL91ABNA0417164300')} today`);
  assert.ok(CONTEXT_TIME_BOX_MS > 0 && CONTEXT_TIME_BOX_MS <= 5000);
});

test('people who work with the supplier, best first, each with its reason; apps, customers and the request itself are left out', async () => {
  const { store, jira, key } = await kiteSite([BOB]);
  jira.hits = kiteHits(key);
  const graph = kiteGraph();
  const c = ctxOf(await supplierContext(store, jira, graph, key, VIEWER, { cloudId: CLOUD }));
  assert.equal(c.short, 'Kite');
  assert.deepEqual(c.people.map(line), [
    `${BOB} · on the colleague list for Kite`,
    `${ALICE} · assigned to 2 Kite issues, commented on 1 Kite issue · not on the colleague list`,
    `${DAVE} · commented on 2 Kite issues · not on the colleague list`,
    `${ERIN} · commented on 1 Kite issue, contributed to 1 Kite page · not on the colleague list`,
    'You · contributed to 1 Kite page · not on the colleague list',
  ]);
  assert.equal(c.hint, 'Only someone on the colleague list on file can confirm the change.');
  assert.ok(!JSON.stringify(c).includes(APP) && !JSON.stringify(c).includes(CUSTOMER), 'no app and no service-desk customer');
  // Related work, newest first: the request itself and a page that does not name Kite are left out;
  // a full IBAN in a summary is masked, as everywhere in the app.
  assert.deepEqual(c.related.map((r) => `${r.kind} ${r.url} ${r.title}`), [
    `issue /browse/SD-4 SD-4 Kite Freight: invoice 7781 short delivery, pay ${maskIban(KITE_NEW)} instead`,
    'page https://example.atlassian.net/wiki/spaces/AP/pages/9001 Kite Freight supplier file',
    'issue /browse/SD-3 SD-3 Kite Freight price list 2027',
    'issue /browse/SD-2 SD-2 Kite Freight onboarding',
  ]);
  assert.equal(c.note, undefined, 'the graph had something');
  assert.equal(c.needsConsent, undefined);
});

test('ranking: the colleague list first, then whoever the gate would take the confirmation from, then by what they did and how recently', async () => {
  const { store } = await kiteSite();
  await recordStep(store, 'V-KITE', { kind: 'callback', phoneUsed: '+31 20 000 0606', confirmed: true }, DAVE, NOW);
  const rec = (await store.getVendor('V-KITE'))!;
  const a = (x: Partial<Activity>): Activity => ({ assigned: 0, reported: 0, commented: 0, contributed: 0, ...x });
  const activity = new Map<string, Activity>([
    [CAROL, a({ assigned: 5, last: Date.parse('2026-12-10T00:00:00Z') })],   // the most active, but she logged the request
    [DAVE, a({ commented: 3 })],                                              // he did the call-back
    [ALICE, a({ assigned: 1, last: Date.parse('2026-12-01T00:00:00Z') })],
    [ERIN, a({ assigned: 1, last: Date.parse('2026-12-09T00:00:00Z') })],     // same score as Alice, more recent
    [VIEWER, a({ reported: 1 })],
  ]);
  assert.deepEqual(rankPeople(activity, rec, VIEWER, 'Kite').map(line), [
    `${ERIN} · assigned to 1 Kite issue`,
    `${ALICE} · assigned to 1 Kite issue`,
    'You · reported 1 Kite issue',
    `${CAROL} · assigned to 5 Kite issues · logged this request`,
    `${DAVE} · commented on 3 Kite issues · did the call-back`,
  ]);
  // With a colleague list, only it can confirm: its people come first, even with nothing found.
  rec.owners = [BOB, ALICE];
  assert.deepEqual(rankPeople(activity, rec, VIEWER, 'Kite', 3).map(line), [
    `${ALICE} · assigned to 1 Kite issue, on the colleague list for Kite`,
    `${BOB} · on the colleague list for Kite`,
    `${CAROL} · assigned to 5 Kite issues · logged this request`,
  ]);
});

test('fallback: an error, an empty answer or a missing scope shows the colleague list on file and a quiet note', async () => {
  for (const mode of ['fail', 'empty'] as const) {
    // A missing scope is not an error in Teamwork Graph: it leaves those objects out, so it looks like 'empty'.
    const { store, jira, key } = await kiteSite([BOB]);
    jira.hits = kiteHits(key);
    const graph = kiteGraph();
    graph.mode = mode;
    const c = ctxOf(await supplierContext(store, jira, graph, key, VIEWER, { cloudId: CLOUD }));
    assert.equal(c.note, 'Teamwork Graph had nothing on Kite yet: new issues and pages can take about 45 minutes to reach it.', mode);
    assert.deepEqual(c.people.map(line), [
      `${BOB} · on the colleague list for Kite`,
      `${ALICE} · assigned to 2 Kite issues · not on the colleague list`,
      `${CAROL} · reported 1 Kite issue · logged this request`,
    ], mode);
    assert.deepEqual(c.related.map((r) => r.url), ['/browse/SD-4', '/browse/SD-3', '/browse/SD-2'], `${mode}: the Jira search still shows`);
  }
  // A port without the search (before 11-dec) and no graph at all: a demo supplier shows its list on file, as before.
  const store = new MemoryStore();
  const jira = new FakeJira();
  jira.searchIssues = undefined;
  const r = await setupSite(store, jira, NOW);
  assert.ok(r.ok);
  if (!r.ok) return;
  const c = ctxOf(await supplierContext(store, jira, undefined, r.issues['CR-1'], VIEWER));
  assert.deepEqual(c.people, [{ who: { name: 'Colleague who works with the supplier (demo persona)' }, reason: 'on the colleague list for Acme' }]);
  assert.equal(c.hint, 'Only someone on the colleague list on file can confirm the change.');
  assert.deepEqual(c.related, []);
  assert.equal(c.note, 'Teamwork Graph had nothing on Acme yet: new issues and pages can take about 45 minutes to reach it.');
  // Only an open change gets the context: the payment run, and a change already decided, get none.
  assert.deepEqual(await supplierContext(store, jira, undefined, r.issues.RUN, VIEWER), { kind: 'none' });
  await recordStep(store, 'V-ACME', { kind: 'callback', phoneUsed: '+34 910 000 101', confirmed: false }, 'demo-treasury', NOW);
  assert.deepEqual(await supplierContext(store, jira, undefined, r.issues['CR-1'], VIEWER), { kind: 'none' });
});

test('consent: before the person allows the app to look as them, the panel falls back and offers "Allow access"; pressed, Forge is asked', async () => {
  const { store, jira, key } = await kiteSite();
  jira.hits = 'consent';
  const graph = kiteGraph();
  graph.mode = 'consent';
  const c = ctxOf(await supplierContext(store, jira, graph, key, VIEWER, { cloudId: CLOUD }));
  assert.equal(c.needsConsent, true);
  assert.equal(c.note, 'Teamwork Graph had nothing on Kite yet: allow the app to look as you.');
  await assert.rejects(supplierContext(store, jira, graph, key, VIEWER, { cloudId: CLOUD, ask: true }), { name: 'NEEDS_AUTHENTICATION_ERR' });
});

test('a site with one user: the related work still shows, and the only person is "You"', async () => {
  const { store, jira, key } = await kiteSite([], VIEWER);   // the same person logs the request and looks at it
  jira.hits = [
    { id: '10021', key: 'SD-7', summary: 'Kite Freight: invoice 7790', updated: '2026-12-09T10:00:00.000+0000', assignee: person(VIEWER), reporter: person(VIEWER) },
    { id: '10022', key: 'SD-8', summary: 'Kite Freight: delivery note missing', updated: '2026-12-02T10:00:00.000+0000', reporter: person(VIEWER) },
  ];
  const graph = new FakeGraph();
  graph.comments = { [issueAri('10021')]: [VIEWER] };
  graph.pages = [{ id: PAGE1, title: 'Kite Freight onboarding checklist', updatedAt: '2026-12-05T10:00:00.000Z' }];
  graph.contributors = { [PAGE1]: [VIEWER] };
  const c = ctxOf(await supplierContext(store, jira, graph, key, VIEWER, { cloudId: CLOUD }));
  assert.deepEqual(c.people.map(line), ['You · assigned to 1 Kite issue, reported 2 Kite issues, commented on 1 Kite issue, contributed to 1 Kite page · logged this request']);
  assert.deepEqual(c.related.map((r) => r.title), ['SD-7 Kite Freight: invoice 7790', 'Kite Freight onboarding checklist', 'SD-8 Kite Freight: delivery note missing']);
  assert.equal(c.related[1].url, '/wiki/pages/viewpage.action?pageId=9001', 'a page without its own link opens by its id');
  assert.equal(c.note, undefined);
  assert.equal(c.hint, undefined, 'no one shown could confirm: the requester cannot');
});

test('the same title again is one line, with how many more, so the team\'s other work still shows (14-dec)', async () => {
  const { store, jira, key } = await kiteSite([], VIEWER);
  const fwd = (n: number) => ({ id: `1003${n}`, key: `SD-${20 + n}`, summary: 'Fwd: Change of bank details', updated: `2026-12-1${n}T10:00:00.000+0000`, reporter: person(VIEWER) });
  const invoice = (n: number) => ({ id: `1004${n}`, key: `SD-${40 + n}`, summary: 'Kite Freight: monthly invoice', updated: `2026-11-0${n}T10:00:00.000+0000`, reporter: person(VIEWER) });
  jira.hits = [fwd(6), fwd(5), fwd(4), fwd(3), fwd(2), fwd(1),
    { id: '10021', key: 'SD-7', summary: 'Kite Freight: invoice 7790', updated: '2026-12-09T10:00:00.000+0000', reporter: person(VIEWER) },
    invoice(3), invoice(2), invoice(1)];
  let c = ctxOf(await supplierContext(store, jira, undefined, key, VIEWER, { cloudId: CLOUD }));
  assert.deepEqual(c.related.map((r) => r.title), ['SD-26 Fwd: Change of bank details (and 5 more with this title)', 'SD-7 Kite Freight: invoice 7790', 'SD-43 Kite Freight: monthly invoice (and 2 more with this title)']);
  // When the search also finds this request's own issue, the other copies of its email are left out.
  jira.hits = [{ id: '10030', key, summary: 'Fwd: Change of bank details', updated: '2026-12-17T10:00:00.000+0000' }, ...jira.hits as IssueHit[]];
  c = ctxOf(await supplierContext(store, jira, undefined, key, VIEWER, { cloudId: CLOUD }));
  assert.deepEqual(c.related.map((r) => r.title), ['SD-7 Kite Freight: invoice 7790', 'SD-43 Kite Freight: monthly invoice (and 2 more with this title)']);
});

test('which accounts earlier issues name: the one on file in an invoice, the requested one in none; found by the app, shown masked (14-dec)', async () => {
  const grouped = (iban: string) => iban.replace(/(.{4})/g, '$1 ').trim();
  const { store, jira, key } = await kiteSite([], VIEWER);
  jira.hits = [
    { id: '10050', key, summary: 'Bank-detail change: Kite Freight B.V. (demo)', text: `Pay ${KITE_NEW} from now on`, updated: '2026-12-11T09:00:00.000+0000' },
    { id: '10051', key: 'SD-50', summary: 'Fwd: Change of bank details', text: `Kite Freight: our new account is ${grouped(KITE_NEW)}`, updated: '2026-12-10T09:00:00.000+0000' },
    { id: '10052', key: 'SD-51', summary: 'Kite Freight: invoice 7790', text: `Kite Freight: invoice 7790, 1,200.00 EUR to ${grouped(KITE_ON_FILE)}.`, updated: '2026-12-01T09:00:00.000+0000' },
    { id: '10053', key: 'SD-52', summary: 'Kite Freight price list 2027', text: 'No account here.', updated: '2026-11-20T09:00:00.000+0000' },
  ];
  let c = ctxOf(await supplierContext(store, jira, undefined, key, VIEWER, { cloudId: CLOUD }));
  // SD-50 has another title, so it is not a copy of this request's email: the new account counts there.
  assert.equal(c.accounts, `The account on file (${maskIban(KITE_ON_FILE)}) is in SD-51; the requested one (${maskIban(KITE_NEW)}) is in SD-50.`);
  assert.ok(!c.accounts!.includes(KITE_NEW) && !c.accounts!.includes(KITE_ON_FILE), 'never a full account');
  assert.ok(jira.searches.every((q) => !/\d{6}/.test(q)), 'no account is sent to Jira');
  // Without SD-50, the new account is in none of them; with neither account, no line at all.
  jira.hits = (jira.hits as IssueHit[]).filter((h) => h.key !== 'SD-50');
  c = ctxOf(await supplierContext(store, jira, undefined, key, VIEWER, { cloudId: CLOUD }));
  assert.match(c.accounts!, /is in SD-51; the requested one \(NL.. .... 0707\) is in none\.$/);
  jira.hits = (jira.hits as IssueHit[]).filter((h) => h.key !== 'SD-51');
  c = ctxOf(await supplierContext(store, jira, undefined, key, VIEWER, { cloudId: CLOUD }));
  assert.equal(c.accounts, undefined);
  // The unit: more than three keys, and a search that hit its cap says so.
  const many = ['SD-1', 'SD-2', 'SD-3', 'SD-4', 'SD-5'].map((k, i) => ({ id: String(i), key: k, summary: `Invoice ${k}`, text: `to ${KITE_ON_FILE}` }));
  assert.equal(accountsLine(many, KITE_ON_FILE, KITE_NEW, 'Kite', true), `The account on file (${maskIban(KITE_ON_FILE)}) is in SD-1, SD-2, SD-3 and 2 more; the requested one (${maskIban(KITE_NEW)}) is in none (the newest 5 that name Kite).`);
  assert.equal(accountsLine(many.slice(0, 2), KITE_ON_FILE, KITE_NEW, 'Kite'), `The account on file (${maskIban(KITE_ON_FILE)}) is in SD-1 and SD-2; the requested one (${maskIban(KITE_NEW)}) is in none.`);
});

test('the demo: Luma\'s earlier invoice gives the account on file, and the ticket path does not read it as a new account (14-dec)', () => {
  const luma = VENDORS.find((v) => v.id === 'V-LUMA')!;
  const invoice = DEMO_HISTORY.find((h) => h.id === 'HIST-LUMA-1B')!;
  assert.ok(invoice.text.replace(/\s/g, '').includes(luma.verifiedIban), 'the invoice gives the account on file');
  const draft = draftFromText(`${invoice.summary}\n${invoice.text}`, VENDORS);
  assert.equal(draft.newIban, undefined, 'no new account: the trigger leaves the invoice alone');
  assert.equal(accountsLine([{ id: '1', key: 'PAY-8', summary: invoice.summary, text: `${invoice.summary}\n${invoice.text}` }], luma.verifiedIban, makeIban('GB', 'WEST12345698765432'), 'Luma'),
    `The account on file (${maskIban(luma.verifiedIban)}) is in PAY-8; the requested one (${maskIban(makeIban('GB', 'WEST12345698765432'))}) is in none.`);
});

test('time-boxed: a graph or a Jira search that never answers costs at most the time box, and the rest still shows', async () => {
  const { store, jira, key } = await kiteSite([BOB]);
  jira.hits = kiteHits(key);
  const graph = kiteGraph();
  graph.mode = 'hang';
  let t0 = Date.now();
  let c = ctxOf(await supplierContext(store, jira, graph, key, VIEWER, { cloudId: CLOUD, timeBoxMs: 150 }));
  // Loose on purpose: a busy machine (a first run, an antivirus scan) must not fail it; without the time box this call never returns.
  assert.ok(Date.now() - t0 < 5_000, `took ${Date.now() - t0} ms`);
  assert.deepEqual(c.related.map((r) => r.url), ['/browse/SD-4', '/browse/SD-3', '/browse/SD-2'], 'the Jira search answered in time');
  assert.equal(c.note, 'Teamwork Graph had nothing on Kite yet: new issues and pages can take about 45 minutes to reach it.');
  jira.hits = 'hang';
  t0 = Date.now();
  c = ctxOf(await supplierContext(store, jira, graph, key, VIEWER, { cloudId: CLOUD, timeBoxMs: 150 }));
  assert.ok(Date.now() - t0 < 5_000, `took ${Date.now() - t0} ms`);
  assert.deepEqual(c.people.map(line), [`${BOB} · on the colleague list for Kite`]);
  assert.deepEqual(c.related, []);
  assert.equal(c.note, 'Teamwork Graph had nothing on Kite yet: new issues and pages can take about 45 minutes to reach it.');
});

test('no bank data leaves the app: Jira gets the supplier\'s name only, the graph gets IDs only', async () => {
  const { store, jira, key } = await kiteSite([BOB]);
  // The setup's own search for tickets still marked ON_HOLD (12-dec): no supplier data in it either.
  const setup = jira.searches.splice(0);
  assert.ok(setup.every((q) => q === 'paymentGateState = ON_HOLD ORDER BY key ASC'), setup.join(' | '));
  jira.hits = kiteHits(key);
  const graph = kiteGraph();
  await supplierContext(store, jira, graph, key, VIEWER, { cloudId: CLOUD });
  assert.deepEqual(jira.searches, ['text ~ "\\"Kite Freight\\"" ORDER BY updated DESC']);
  assert.deepEqual(graph.sent, [`ari:cloud:identity::user/${VIEWER}`, issueAri('10011'), issueAri('10010'), issueAri('10009'), PAGE1]);
  const sent = [...setup, ...jira.searches, ...graph.sent].join('\n');
  for (const secret of [KITE_NEW, KITE_ON_FILE, 'DEMO', '0707', '0606', '+31', 'kitefreight', '@']) {
    assert.ok(!sent.includes(secret), `"${secret}" was sent`);
  }
});

test('read-only: PAY, HOLD, BLOCK and ESCALATE are the same with the context or without it, and nothing is written', async () => {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await setupSite(store, jira, NOW);
  assert.ok(r.ok);
  if (!r.ok) return;
  // A busy graph and search: they name people who are not on any colleague list.
  jira.hits = [{ id: '20001', key: 'SD-9', summary: 'Acme Supplies: invoice 4471 short delivery (Orbis Facility, Nordlicht Logistik)', updated: '2026-12-10T10:00:00.000+0000', assignee: person(ALICE), reporter: person(ERIN) }];
  const graph = new FakeGraph();
  graph.comments = { [issueAri('20001')]: [DAVE, ALICE] };
  graph.pages = [{ id: PAGE1, title: 'Acme Supplies supplier file', updatedAt: '2026-12-08T10:00:00.000Z' }];
  graph.contributors = { [PAGE1]: [ALICE] };

  const decisions = async () => {
    const out: string[] = [];
    const human: Caller = { type: 'human', id: 'treasury' };
    const agent: Caller = { type: 'agent', id: 'claude-agent', mandateLimit: 25_000 };
    for (const rec of await store.listVendors()) {
      const s = toState(rec);
      const asks: [string, number, Caller][] = [
        [rec.vendor.verifiedIban, 1_000, human], [rec.vendor.verifiedIban, 30_000, agent],
        [rec.pending?.request.newIban ?? rec.vendor.verifiedIban, 1_000, human], [makeIban('LT', '9999900000000123'), 1_000, human],
      ];
      for (const [iban, amount, caller] of asks) out.push(`${rec.vendor.id} ${amount} ${caller.type} ${canPay(s, iban, amount, caller).decision}`);
    }
    const file = await checkPaymentFile(store, samplePaymentFile('pain.001'), 'treasury');
    out.push(JSON.stringify(file.summary), ...file.rows.map((row) => `${row.supplier} ${row.decision}`));
    out.push(JSON.stringify(await validateIssue(store, jira, r.issues.RUN, 'treasury')));
    for (const id of ['CR-1', 'CR-2', 'CR-3']) {
      for (const as of [undefined, 'demo-treasury', 'demo-owner', 'demo-controller']) {
        const v = await issueView(store, jira, r.issues[id], ALICE, as);
        out.push(`${id} ${as} ${v.kind === 'change' ? JSON.stringify(v.model.actions) : v.kind}`);
      }
    }
    return out;
  };
  const dump = () => JSON.stringify(Object.entries(store).map(([k, v]) => [k, v instanceof Map ? [...v] : v]));

  const before = await decisions();
  for (const d of ['PAY', 'HOLD', 'BLOCK', 'ESCALATE']) assert.ok(before.some((l) => l.endsWith(` ${d}`)), `the check covers ${d}`);
  const stored = dump();
  const writes = jira.writes;
  for (const id of ['CR-1', 'CR-2', 'CR-3']) {
    const c = ctxOf(await supplierContext(store, jira, graph, r.issues[id], ALICE, { cloudId: CLOUD }));
    assert.ok(c.people.length > 1 && c.related.length > 0, id);
  }
  assert.equal(dump(), stored, 'nothing written to app storage');
  assert.equal(jira.writes, writes, 'nothing written to Jira');
  assert.deepEqual(await decisions(), before);
  // Alice is a suggestion, not a colleague on Acme's list: the gate still refuses her confirmation.
  const own = await recordStepFor(store, jira, r.issues['CR-1'], { kind: 'owner', expected: true }, ALICE, NOW);
  assert.equal(own.ok, false);
  assert.equal((await store.getVendor('V-ACME'))!.pending!.verification.ownerConfirmation, undefined);
});

// The real adapters, against Forge's own fetch (as in review2-10dec.test.ts); they need the Forge SDK.
const sdk = await import('@forge/api').then(() => true, () => false);
test('the real adapters: the graph gets only ARIs, as the person; a shape it refuses is tried once more; the search runs as the person', { skip: sdk ? false : 'needs npm install (@forge/api)' }, async () => {
  const { ForgeTeamworkGraph } = await import('../src/forge/teamwork-graph.ts');
  const { ForgeJira } = await import('../src/forge/jira.ts');
  const g = globalThis as unknown as { __forge_fetch__?: unknown; __forge_runtime__?: unknown };
  const saved = { fetch: g.__forge_fetch__, runtime: g.__forge_runtime__ };
  const calls: { meta: { provider?: string }; path: string; init: { method?: string; body?: string; headers?: Record<string, string> } }[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  g.__forge_runtime__ = { contextAri: `ari:cloud:jira::site/${CLOUD}` };
  g.__forge_fetch__ = async (meta: { provider?: string }, path: unknown, init: { method?: string; body?: string; headers?: Record<string, string> }) => {
    const p = typeof path === 'string' ? path : String((path as { value?: string })?.value ?? path);
    calls.push({ meta, path: p, init });
    if (p === '/graphql/twg') {
      const q = JSON.parse(init.body!).query as string;
      if (q.includes('author { __typename accountId }')) {
        return json({ data: null, errors: [{ message: "Validation error (FieldUndefined@[c0/edges/node/author/accountId]) : Field 'accountId' in type 'User' is undefined" }] });
      }
      if (q.includes('jiraWorkItemComments')) {
        return json({ data: {
          c0: { edges: [{ node: { __typename: 'JiraWorkItemComment', author: { __typename: 'AtlassianUser', accountId: ALICE } } }, { node: { __typename: 'JiraWorkItemComment', author: { __typename: 'AppUser', accountId: APP } } }] },
          c1: { edges: [] },
        } });
      }
      if (q.includes('atlassianUserContent')) {
        return json({ data: { atlassianUserContent: { edges: [
          { node: { __typename: 'ConfluencePage', id: PAGE1, title: 'Kite Freight supplier file', webUrl: 'https://example.atlassian.net/wiki/x', lastUpdatedAt: '2026-12-08T10:00:00Z' } },
          { node: { __typename: 'JiraWorkItem' } },
        ] } } });
      }
      if (q.includes('confluencePageContributors')) return json({ data: { p0: { edges: [{ node: { __typename: 'AtlassianUser', accountId: ERIN } }] } } });
    }
    if (p.startsWith('/rest/api/3/search/jql')) {
      return json({ issues: [{ id: 10011, key: 'SD-4', fields: { summary: 'Kite Freight: invoice', updated: '2026-12-10T09:00:00.000+0100', assignee: person(ALICE), reporter: null } }] });
    }
    return new Response(null, { status: 404 });
  };
  try {
    const graph = new ForgeTeamworkGraph();
    const authors = await graph.commentAuthors([issueAri('10011'), issueAri('10010'), `Kite Freight ${KITE_NEW}`]);
    assert.deepEqual(authors, { [issueAri('10011')]: [ALICE], [issueAri('10010')]: [] }, 'no app; what is not an ARI is never sent');
    const twg = () => calls.filter((c) => c.path === '/graphql/twg');
    assert.equal(twg().length, 2, 'the shape the graph refused, then the other one');
    for (const c of twg()) {
      assert.equal(c.meta.provider, 'user', 'as the person looking');
      assert.equal(c.init.method, 'POST');
      assert.equal(c.init.headers?.['X-Query-Context'], `ari:cloud:jira::site/${CLOUD}`);
      const body = JSON.parse(c.init.body!);
      assert.deepEqual(Object.values(body.variables), [issueAri('10011'), issueAri('10010')], 'only ARIs');
      assert.equal(body.operationName, 'paymentGate_supplierComments');
    }
    await graph.commentAuthors([issueAri('10011')]);
    assert.equal(twg().length, 3, 'next time, the shape it accepted goes first');
    assert.deepEqual(await graph.pagesOf(`ari:cloud:identity::user/${VIEWER}`), [{ id: PAGE1, title: 'Kite Freight supplier file', url: 'https://example.atlassian.net/wiki/x', updatedAt: '2026-12-08T10:00:00Z' }]);
    assert.deepEqual(await graph.pageContributors([PAGE1]), { [PAGE1]: [ERIN] });
    assert.ok(twg().every((c) => !c.init.body!.includes(KITE_NEW)));

    const hits = await new ForgeJira().searchIssues(supplierJql('Kite Freight'), 11);
    const search = calls.find((c) => c.path.startsWith('/rest/api/3/search/jql'))!;
    assert.equal(search.meta.provider, 'user', 'the search runs as the person: only issues they may see');
    const q = new URLSearchParams(search.path.split('?')[1]);
    assert.equal(q.get('jql'), 'text ~ "\\"Kite Freight\\"" ORDER BY updated DESC');
    assert.equal(q.get('fields'), 'summary,updated,assignee,reporter,description');
    assert.equal(q.get('maxResults'), '11');
    assert.deepEqual(hits, [{ id: '10011', key: 'SD-4', summary: 'Kite Freight: invoice', updated: '2026-12-10T09:00:00.000+0100', assignee: person(ALICE), reporter: undefined, text: 'Kite Freight: invoice' }]);
  } finally {
    g.__forge_fetch__ = saved.fetch;
    g.__forge_runtime__ = saved.runtime;
  }
});
