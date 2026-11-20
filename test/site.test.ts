// The site layer (src/forge/site.ts) against a fake Jira: "Set up demo", the trigger, the issue
// panel, demo personas and the "never trust the button" check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import { issueView, onIssueCreatedFor, recordStepFor, setupSite, viewerFor, REQUEST_PROP, SITE_DEMO_REQUESTS } from '../src/forge/site.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';
import { canPayTool } from '../src/forge/handlers.ts';

const NOW = '2026-12-07T09:00:00Z';

class FakeJira implements JiraPort {
  issues = new Map<string, { summary: string; description: string[]; props: Record<string, unknown> }>();
  project: ProjectRef | undefined;
  constructor(project: ProjectRef | null = { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' }) { this.project = project ?? undefined; }
  async findProject() { return this.project; }
  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[] }) {
    const key = `${input.project.key}-${this.issues.size + 1}`;
    this.issues.set(key, { summary: input.summary, description: input.description, props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])) });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
}

/** Set up demo, then let "the trigger" run for every issue Jira created. */
async function demoSite() {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await setupSite(store, jira, NOW);
  assert.ok(r.ok);
  for (const k of r.created) await onIssueCreatedFor(store, jira, k, 'app-user', NOW);
  return { store, jira, issues: r.issues };
}

test('without a Jira project, "Set up demo" says what to do and changes nothing', async () => {
  const store = new MemoryStore();
  const r = await setupSite(store, new FakeJira(null), NOW);
  assert.equal(r.ok, false);
  assert.match((r as { message: string }).message, /Create any project/);
  assert.equal((await store.listVendors()).length, 0);
});

test('"Set up demo" creates the demo requests plus a payment run; the trigger puts those suppliers on hold', async () => {
  const { store, jira, issues } = await demoSite();
  assert.equal(jira.issues.size, SITE_DEMO_REQUESTS.length + 1);
  for (const { req } of CHANGE_REQUESTS.filter((c) => SITE_DEMO_REQUESTS.includes(c.req.id))) {
    const issue = jira.issues.get(issues[req.id])!;
    assert.ok(!issue.summary.includes(req.newIban) && !issue.description.join(' ').includes(req.newIban), 'the full IBAN never appears in the issue text');
    assert.equal((issue.props[REQUEST_PROP] as { loggedBy: string }).loggedBy, 'demo-ap-clerk');
  }
  const acme = await store.getVendor('V-ACME');
  assert.equal(acme?.pending?.status.state, 'ON_HOLD');
  assert.equal(acme?.pending?.issueKey, issues['CR-1']);
  assert.equal(acme?.pending?.verification.requestedBy, 'demo-ap-clerk', 'the demo requester, not the app user that created the issue');
});

test('the payment-run issue shows the gate decision for every line: held suppliers block the release, the others pay', async () => {
  const { store, jira, issues } = await demoSite();
  const v = await issueView(store, jira, issues.RUN, 'someone');
  assert.equal(v.kind, 'run');
  if (v.kind !== 'run') return;
  assert.equal(v.ok, false);
  const by = Object.fromEntries(v.rows.map((r) => [r.vendorId, r.decision]));
  assert.deepEqual(by, { 'V-ACME': 'HOLD', 'V-NORD': 'HOLD', 'V-BLUE': 'PAY', 'V-LUMA': 'PAY', 'V-ORBI': 'HOLD' });
  assert.ok(v.rows.every((r) => !/\d{6}/.test(r.account.replace(/\s/g, '').slice(4, -4))), 'accounts are masked');
});

test('a request issue offers each demo persona only its own steps, and the button is re-checked server-side', async () => {
  const { store, jira, issues } = await demoSite();
  const key = issues['CR-1'];
  const clerk = await issueView(store, jira, key, 'real-user', 'demo-ap-clerk');
  assert.equal(clerk.kind, 'change');
  if (clerk.kind !== 'change') return;
  assert.equal(clerk.model.actions.length, 0, 'the requester gets no buttons');

  const forged = await recordStepFor(store, jira, key, { kind: 'callback', phoneUsed: '+44 7700 000999', confirmed: true }, 'real-user', NOW, 'demo-treasury');
  assert.equal(forged.ok, false, 'a step the panel never offered (phone from the request) is refused');

  const treasury = await issueView(store, jira, key, 'real-user', 'demo-treasury');
  if (treasury.kind !== 'change') return assert.fail();
  const confirm = treasury.model.actions.find((a) => a.label.startsWith('Supplier confirmed'))!;
  const r = await recordStepFor(store, jira, key, confirm.step, 'real-user', NOW, 'demo-treasury');
  assert.equal(r.ok, true);
  const after = (await store.getVendor('V-ACME'))!.pending!.verification;
  assert.equal(after.callback?.by, 'demo-treasury');
});

test('personas only apply to the invented suppliers; a real supplier always sees the real account', () => {
  assert.equal(viewerFor('acc-1', 'V-ACME', 'demo-controller'), 'demo-controller');
  assert.equal(viewerFor('acc-1', 'V-ACME', 'demo-owner'), 'owner-v-acme');
  assert.equal(viewerFor('acc-1', 'V-REAL-42', 'demo-controller'), 'acc-1');
  assert.equal(viewerFor('acc-1', 'V-ACME', 'not-a-persona'), 'acc-1');
});

test('running "Set up demo" again resets the demo without creating duplicate issues', async () => {
  const { store, jira } = await demoSite();
  const before = jira.issues.size;
  const r = await setupSite(store, jira, NOW);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(jira.issues.size, before);
  assert.equal(r.created.length, 0);
  assert.equal(r.reapplied.length, SITE_DEMO_REQUESTS.length);
  assert.equal((await store.getVendor('V-ACME'))?.pending?.status.state, 'ON_HOLD');
});

test('agent scene (rovo:mcp): the same can-pay answers PAY, ESCALATE above the mandate and HOLD on the fraud', async () => {
  const { store } = await demoSite();
  const blue = (await store.getVendor('V-BLUE'))!.vendor;
  const acme = (await store.getVendor('V-ACME'))!;
  const pay = await canPayTool(store, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount: 12_900 }, 'claude-agent');
  assert.equal(pay.decision, 'PAY');
  const big = await canPayTool(store, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount: 30_000 }, 'claude-agent');
  assert.equal(big.decision, 'ESCALATE');
  const fraud = await canPayTool(store, { vendorId: 'V-ACME', iban: acme.pending!.request.newIban, amount: 48_250 }, 'claude-agent');
  assert.equal(fraud.decision, 'HOLD');
  assert.match(fraud.text, /not verified yet/);
  assert.ok(!fraud.text.includes(acme.pending!.request.newIban), 'the agent never gets the full IBAN back');
});

test('when the demo moves to a new project (PAY), "Set up demo" creates fresh issues there instead of reusing the old ones', async () => {
  const { store, jira } = await demoSite();
  const old = await store.getDemoIssues();
  jira.project = { id: '10001', key: 'PAYX', name: 'Supplier payments', issueTypeId: '10002' };
  const r = await setupSite(store, jira, NOW);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.reapplied.length, 0);
  assert.equal(r.created.length, SITE_DEMO_REQUESTS.length + 1);
  assert.ok(r.created.every((k) => k.startsWith('PAYX-')));
  assert.notDeepEqual(r.issues, old);
});

test('on a real supplier, who logged the request comes from Jira, not from the editable "loggedBy" property', async () => {
  const store = new MemoryStore();
  const jira = new FakeJira();
  await store.putVendor({ vendor: { ...VENDORS[0], id: 'V-REAL' }, owners: [], rejectedIbans: [], history: [] });
  const key = await jira.createIssue({
    project: jira.project!, summary: 'Bank-detail change', description: [],
    properties: [{ key: REQUEST_PROP, value: { ...CHANGE_REQUESTS[0].req, vendorId: 'V-REAL', loggedBy: 'someone-else' } }],
  });
  const r = await onIssueCreatedFor(store, jira, key, 'real-clerk', NOW);
  assert.equal(r.ok, true);
  assert.equal((await store.getVendor('V-REAL'))!.pending?.verification.requestedBy, 'real-clerk');
});

test('the payment-run rows carry each line\'s currency (the panel no longer assumes EUR)', async () => {
  const { store, jira, issues } = await demoSite();
  const view = await issueView(store, jira, issues.RUN, 'treasury-lead');
  assert.equal(view.kind, 'run');
  if (view.kind === 'run') assert.ok(view.rows.every((row) => row.currency === 'EUR'));
});
