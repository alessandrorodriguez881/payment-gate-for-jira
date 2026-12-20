// pay-supplier (21-dec, door-2 jury, judge A: "the gate closes nothing: whoever does not ask, pays; the MCP
// scene shows an agent that obeys, not a control"). An AI agent's way to pay through the app: the gate decides
// first, with can-pay's rules and daily mandate, and only a PAY becomes a payment run of one line, a Jira issue
// for a person to release, which the workflow validator checks again then. Anything else creates nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FORGE_KEY, MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import type { Note } from '../src/forge/issue-notes.ts';
import { agentPayRef, appIssue, issueView, paySupplier, RUN_PROP, validateIssue } from '../src/forge/site.ts';
import { onChangeRequest, setupDemo } from '../src/forge/handlers.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';
import { makeIban, normalizeIban } from '../src/core/iban.ts';

const NOW = '2026-12-21T09:00:00Z';
const DAY = NOW.slice(0, 10);
const AGENT = 'agent-pay';
const blue = VENDORS.find((v) => v.id === 'V-BLUE')!;
const ACME_FRAUD = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req.newIban;

type Made = { summary: string; description: string[]; props: Record<string, unknown>; comments: Note[] };
class FakeJira implements JiraPort {
  issues = new Map<string, Made>();
  project: ProjectRef | undefined = { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' };
  failCreate = false;
  canCreateIn?: (projectKey: string) => Promise<boolean>;
  async findProject() { return this.project; }
  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[] }) {
    if (this.failCreate) throw new Error('Jira create failed (500)');
    const key = `${input.project.key}-${40 + this.issues.size + 1}`;
    this.issues.set(key, { summary: input.summary, description: input.description, props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])), comments: [] });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) { this.issues.get(k)!.props[prop] = structuredClone(value); }
  async isAdmin() { return true; }
  async addComment(k: string, note: Note) { this.issues.get(k)!.comments.push(structuredClone(note)); }
}

async function demo() {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  return { store, jira: new FakeJira() };
}
const pay = (s: MemoryStore, j: FakeJira, amount: number, invoice?: string, iban = blue.verifiedIban, vendorId = 'V-BLUE') =>
  paySupplier(s, j, { vendorId, iban, amount, ...(invoice === undefined ? {} : { invoice }) }, AGENT, NOW);

test('a PAY becomes a payment run of one line, for a person to release; the issue has no full account', async () => {
  const { store, jira } = await demo();
  const a = await pay(store, jira, 12_900, 'BW-2291');
  assert.equal(a.decision, 'PAY');
  assert.equal(a.paid, true);
  assert.equal(a.issueKey, 'PAY-41');
  assert.match(a.text, /^PAY for Bluewave Cloud Ltd .* Put in a payment run, PAY-41, for a person to release in Jira; the gate checks it again then\. The app itself sends nothing to the bank\.$/);
  const made = jira.issues.get('PAY-41')!;
  assert.equal(made.summary, `Payment run from an AI agent (${DAY}): 1 payment to Bluewave Cloud Ltd (demo), invoice BW-2291`);
  assert.deepEqual(made.props[RUN_PROP], { ref: agentPayRef(AGENT, DAY, 'BW-2291'), payments: 1 });
  assert.ok(!JSON.stringify(made).includes(normalizeIban(blue.verifiedIban)), 'the issue never carries the full account');
  const it = await appIssue(store, jira, 'PAY-41');
  assert.equal(it.kind, 'run');
  assert.deepEqual(it.kind === 'run' ? it.lines : [], [{ vendorId: 'V-BLUE', iban: normalizeIban(blue.verifiedIban), amount: 12_900 }]);
  // The panel shows it as any payment run, and it passes the validator while the line is payable.
  const view = await issueView(store, jira, 'PAY-41', 'someone');
  assert.equal(view.kind, 'run');
  assert.equal(view.kind === 'run' ? view.ok : false, true);
  assert.deepEqual(await validateIssue(store, jira, 'PAY-41', 'a-person'), { result: true });
  // It counts against the agent's daily mandate, like can-pay.
  assert.equal(await store.getMandateUsed(AGENT, DAY), 12_900);
});

test('HOLD, BLOCK and ESCALATE create nothing: not paid', async () => {
  const { store, jira } = await demo();
  // The fraud email's change, logged by the clerk: Acme is on hold, and its new account is HOLD.
  assert.equal((await onChangeRequest(store, 'PAY-1', CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req, 'clerk', NOW)).ok, true);
  const hold = await pay(store, jira, 48_250, 'ACME-117', ACME_FRAUD, 'V-ACME');
  assert.equal(hold.decision, 'HOLD');
  assert.equal(hold.paid, false);
  assert.match(hold.text, /^Not paid\. HOLD for Acme Supplies.* Nothing was put in a payment run\.$/);
  const block = await pay(store, jira, 100, 'X-1', makeIban('FR', '99990' + '08880' + '00000000888' + '88'), 'V-ORBI');
  assert.equal(block.paid, false);
  assert.notEqual(block.decision, 'PAY');
  const unknown = await pay(store, jira, 100, 'X-2', blue.verifiedIban, 'V-NOBODY');
  assert.equal(unknown.decision, 'BLOCK');
  assert.equal(unknown.paid, false);
  const escalate = await pay(store, jira, 30_000, 'BW-9999');
  assert.equal(escalate.decision, 'ESCALATE');
  assert.equal(escalate.paid, false);
  assert.equal(jira.issues.size, 0);
  assert.equal(await store.getMandateUsed(AGENT, DAY), 0);
});

test('no account or no amount is never paid, even for a payable supplier', async () => {
  const { store, jira } = await demo();
  for (const input of [{ vendorId: 'V-BLUE', amount: 100 }, { vendorId: 'V-BLUE', iban: blue.verifiedIban }, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount: 'a lot' }]) {
    const a = await paySupplier(store, jira, input, AGENT, NOW);
    assert.equal(a.paid, false, JSON.stringify(input));
    assert.notEqual(a.decision, 'PAY');
  }
  assert.equal(jira.issues.size, 0);
});

test('the same invoice twice is one run, counted once; without an invoice every PAY is a run and counts', async () => {
  const { store, jira } = await demo();
  const first = await pay(store, jira, 1_000, 'BW-1');
  const again = await pay(store, jira, 1_000, 'BW-1');
  assert.equal(again.paid, true);
  assert.equal(again.issueKey, first.issueKey);
  assert.match(again.text, /Invoice BW-1 is already in a payment run today, PAY-41: it was not added again\.$/);
  assert.equal(jira.issues.size, 1);
  assert.equal(await store.getMandateUsed(AGENT, DAY), 1_000);
  // The same number with another amount is ESCALATE (can-pay's rule), and nothing more is made.
  assert.equal((await pay(store, jira, 2_000, 'BW-1')).decision, 'ESCALATE');
  assert.equal(jira.issues.size, 1);
  await pay(store, jira, 500);
  await pay(store, jira, 500);
  assert.equal(jira.issues.size, 3);
  assert.equal(await store.getMandateUsed(AGENT, DAY), 2_000);
});

test('the run is checked again when a person releases it: a change logged after the PAY blocks it', async () => {
  const { store, jira } = await demo();
  const a = await pay(store, jira, 12_900, 'BW-2291');
  assert.equal(a.paid, true);
  const fraud = { ...CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req, id: 'CR-BLUE', vendorId: 'V-BLUE', newIban: makeIban('LT', '9999900000000777') };
  assert.equal((await onChangeRequest(store, 'PAY-7', fraud, 'clerk', NOW)).ok, true);
  const v = await validateIssue(store, jira, a.issueKey!, 'a-person');
  assert.equal(v.result, false);
  assert.match(String((v as { errorMessage?: string }).errorMessage), /Payment run blocked by the payment gate: 1 of 1 line cannot be paid \(1 on hold\)/);
});

test('no Jira project, or Jira refusing the issue: not paid, and the agent is told', async () => {
  const { store, jira } = await demo();
  jira.project = undefined;
  const a = await pay(store, jira, 1_000, 'BW-2');
  assert.equal(a.paid, false);
  assert.match(a.text, /^Not paid\. No Jira project was found for the payment run\./);
  jira.project = { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' };
  jira.failCreate = true;
  const b = await pay(store, jira, 1_000, 'BW-3');
  assert.equal(b.paid, false);
  assert.match(b.text, /^Not paid\. Jira did not create the payment run \(Error: Jira create failed \(500\)\)\. Nothing was put in a payment run: ask again in a minute \(the same invoice is not counted twice\)\.$/);
  // Asked again once Jira works: the same invoice is paid once and counted once.
  jira.failCreate = false;
  const c = await pay(store, jira, 1_000, 'BW-3');
  assert.equal(c.paid, true);
  assert.equal(jira.issues.size, 1);
});

test('the person the agent acts for must be allowed to create issues in the project, as for "Report a change"', async () => {
  const { store, jira } = await demo();
  jira.canCreateIn = async () => false;
  const a = await pay(store, jira, 1_000, 'BW-4');
  assert.equal(a.paid, false);
  assert.match(a.text, /^Not paid\. You cannot create issues in PAY, so the payment gate will not create one for you\. .* Nothing was put in a payment run\.$/);
  // Jira not answering, or Forge asking the person for consent first (an agent has no page to show it on): nothing is created.
  jira.canCreateIn = async () => { throw new Error('Jira permission check failed (500)'); };
  const b = await pay(store, jira, 1_000, 'BW-5');
  assert.equal(b.paid, false);
  assert.match(b.text, /^Not paid\. Jira could not say whether you can create issues in PAY, so nothing was created\. Try again in a minute\. Nothing was put in a payment run\.$/);
  jira.canCreateIn = async () => { throw Object.assign(new Error('consent'), { name: 'NEEDS_AUTHENTICATION_ERR' }); };
  const c = await pay(store, jira, 1_000, 'BW-5');
  assert.equal(c.paid, false);
  assert.match(c.text, /^Not paid\. Jira did not say whether you can create issues in PAY \(open the Payment gate app once in Jira and allow access\), so nothing was created\. Nothing was put in a payment run\.$/);
  assert.equal(jira.issues.size, 0);
  // Allowed: the same invoice is paid once, and counted once.
  jira.canCreateIn = async (k) => k === 'PAY';
  assert.equal((await pay(store, jira, 1_000, 'BW-5')).paid, true);
  assert.equal(jira.issues.size, 1);
  // A HOLD never gets that far: it is not paid whoever asks.
  jira.canCreateIn = async () => { throw new Error('should not be asked'); };
  assert.equal((await pay(store, jira, 100, 'X-9', blue.verifiedIban, 'V-NOBODY')).paid, false);
});

test('the run is kept under a key Forge storage accepts, whatever the agent id and the invoice text (21-dec, dev site)', async () => {
  const { store, jira } = await demo();
  const odd = 'inv/2026 "7", [Q4] \u20ac';
  const a = await paySupplier(store, jira, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount: 1_000, invoice: odd }, '712020:abc-def', NOW);
  assert.equal(a.paid, true, a.text);
  const ref = (jira.issues.get(a.issueKey!)!.props[RUN_PROP] as { ref: string }).ref;
  assert.match(`ref:${ref}`, FORGE_KEY);
  assert.match(ref, /^agent-pay-[0-9a-f]{64}$/);
  // Asked again: the same run, found under the same key.
  const again = await paySupplier(store, jira, { vendorId: 'V-BLUE', iban: blue.verifiedIban, amount: 1_000, invoice: odd }, '712020:abc-def', NOW);
  assert.equal(again.issueKey, a.issueKey);
  assert.equal(jira.issues.size, 1);
  // Agent id and invoice stay apart: moving a character from one to the other is another key.
  assert.notEqual(agentPayRef('a"', DAY, 'x'), agentPayRef('a', DAY, '"x'));
  // The memory store refuses what Forge refuses, so a key like the first one (JSON) fails here too.
  await assert.rejects(store.putIssueRecord('agent-pay:["x"]', { kind: 'run', lines: [], by: 'x' }), /must match pattern/);
});

test('the manifest offers pay-supplier to the Rovo agent and over MCP, and the prompt says when to use it', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  assert.match(manifest, /- key: pay-supplier\n\s+name: Pay a supplier through the gate\n\s+function: pay-supplier-fn\n\s+actionVerb: CREATE/);
  assert.match(manifest, /rovo:mcp:[\s\S]*tools:\n\s+- can-pay\n\s+- pay-supplier\n/);
  assert.match(manifest, /actions:\n\s+- can-pay\n\s+- pay-supplier\n/);
  assert.match(manifest, /- key: pay-supplier-fn\n\s+handler: index\.paySupplierAction/);
  const prompt = readFileSync(new URL('../prompts/agent.md', import.meta.url), 'utf8');
  assert.match(prompt, /Only when the person asks you to pay a supplier \(not just to check\), call "pay-supplier"/);
});
