// Option 4 (23-nov): the policy as a Confluence page, and every warning, hold and answer linked to its section.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import type { ConfluencePort, PageRef, SpaceRef } from '../src/forge/confluence.ts';
import { issueView, onIssueCreatedFor, samplePaymentFile, setupSite } from '../src/forge/site.ts';
import { canPayTool, checkPaymentFile, explainHold, validateRun } from '../src/forge/handlers.ts';
import { publishPolicyPage, rankSpaces } from '../src/forge/policy-page.ts';
import { anchorName, anchorsFromView, policyLink, policySections, policyStorage, sectionOf } from '../src/core/policy-text.ts';
import { DEFAULT_POLICY } from '../src/core/gate.ts';

const NOW = '2026-12-07T09:00:00Z';
const BASE = 'https://example.atlassian.net/wiki';

class FakeJira implements JiraPort {
  issues = new Map<string, { props: Record<string, unknown> }>();
  async findProject(): Promise<ProjectRef> { return { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' }; }
  async createIssue(input: { project: ProjectRef; properties: { key: string; value: unknown }[] }) {
    const key = `PAY-${this.issues.size + 1}`;
    this.issues.set(key, { props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])) });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) { this.issues.get(k)!.props[prop] = structuredClone(value); }
  async isAdmin(_accountId: string) { return true; }
}

/** Renders anchors the way Confluence does: the page title without spaces, a dash, the anchor name. */
class FakeConfluence implements ConfluencePort {
  pages = new Map<string, PageRef & { storage: string }>();
  creates = 0;
  spaces: SpaceRef[] = [{ id: '1', key: 'RO', name: 'Read only' }, { id: '2', key: 'FIN', name: 'Finance' }];
  readOnly = new Set(['1']);
  down: boolean;
  constructor(down = false) { this.down = down; }
  private check() { if (this.down) throw new Error('Confluence page create failed (403): not connected'); }
  async listSpaces() { this.check(); return this.spaces; }
  async getPage(id: string) { this.check(); const p = this.pages.get(id); return p ? { ...p } : undefined; }
  async findPageByTitle(title: string) { return [...this.pages.values()].find((p) => p.title === title); }
  async createPage(spaceId: string, title: string, storage: string) {
    this.check();
    if (this.readOnly.has(spaceId)) throw new Error('Confluence page create failed (403): no permission in this space');
    const id = String(100 + ++this.creates);
    const p = { id, title, version: 1, spaceId, url: `${BASE}/spaces/FIN/pages/${id}/${encodeURIComponent(title)}`, storage };
    this.pages.set(id, p);
    return { ...p };
  }
  async updatePage(page: PageRef, storage: string) {
    const p = { ...this.pages.get(page.id)!, version: page.version + 1, storage };
    this.pages.set(page.id, p);
    return { ...p };
  }
  async getPageView(id: string) {
    const p = this.pages.get(id)!;
    const prefix = p.title.replace(/\s+/g, '');
    return p.storage.replace(/<ac:structured-macro ac:name="anchor"><ac:parameter ac:name="">([^<]+)<\/ac:parameter><\/ac:structured-macro>/g,
      (_m, a) => `<span class="confluence-anchor-link" id="${prefix}-${a}"></span>`);
  }
}

async function demoSite(confluence?: ConfluencePort) {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await setupSite(store, jira, NOW, confluence);
  assert.ok(r.ok);
  for (const k of r.created) await onIssueCreatedFor(store, jira, k, 'app-user', NOW);
  return { store, jira, setup: r };
}

test('every rule number the gate can cite has its own section in the policy text', () => {
  const cited = new Set<string>();
  for (const f of ['src/core/gate.ts', 'src/forge/handlers.ts']) {
    for (const m of readFileSync(f, 'utf8').matchAll(/§(\d+\.\d+)/g)) cited.add(m[1]);
  }
  const written = new Set(policySections().flatMap((c) => c.sections.map((s) => s.id)));
  assert.ok(cited.size >= 10);
  for (const id of cited) assert.ok(written.has(id), `§${id} is cited by the gate but has no section on the policy page`);
});

test('the page text uses the same numbers as the gate, says editing it changes nothing, and escapes its text', () => {
  const xml = policyStorage();
  assert.match(xml, /10,000 or more/);
  assert.match(xml, new RegExp(`within ${DEFAULT_POLICY.paymentSoonDays} days`));
  assert.match(xml, /Editing this page does not change what the gate does/);
  assert.match(xml, /25,000 in the demo/);
  assert.equal((xml.match(/ac:name="anchor"/g) ?? []).length, policySections().flatMap((c) => c.sections).length);
  assert.ok(!/"urgent"/.test(xml) && /&quot;urgent&quot;/.test(xml), 'quotes are escaped in the XML');
});

test('rule numbers and anchors: "§3.2" anywhere in the rule text, any Confluence id format', () => {
  assert.equal(sectionOf('AP-POL-07 Supplier bank detail changes §3.2'), '3.2');
  assert.equal(sectionOf('§2.1'), '2.1');
  assert.equal(sectionOf('no rule'), undefined);
  assert.equal(anchorName('5.1'), 'pg-s5-1');
  assert.deepEqual(anchorsFromView('<span id="AP-POL-07Supplier-pg-s3-2"></span><h3 id="x-pg-s1-1">'), { '3.2': 'AP-POL-07Supplier-pg-s3-2', '1.1': 'x-pg-s1-1' });
  // As Confluence Cloud rendered it on the dev site (23-nov): heading id, prefixed anchor, bare anchor.
  const real = '<h3 id="AP-POL-07Supplierbankdetailchanges-pg-s3-2§3.2Holduntilverified"><span id="AP-POL-07Supplierbankdetailchanges-pg-s3-2"></span><span id="pg-s3-2"></span>';
  assert.deepEqual(anchorsFromView(real), { '3.2': 'pg-s3-2' }, 'the bare anchor, the one the browser scrolls to');
  const page = { id: '1', url: `${BASE}/p/1`, title: 't', version: 1, anchors: { '3.2': 'T-pg-s3-2' }, updatedAt: NOW };
  assert.equal(policyLink(page, 'X §3.2'), `${BASE}/p/1#T-pg-s3-2`);
  assert.equal(policyLink(page, 'X §9.9'), `${BASE}/p/1`, 'a section without an anchor links to the page');
  assert.equal(policyLink(undefined, 'X §3.2'), undefined);
});

test('the policy goes to a finance space if there is one, else legal or compliance, else the first space', () => {
  const sp = (key: string, name: string) => ({ id: key, key, name });
  const site = [sp('EO', 'Employee Onboarding'), sp('LEGAL', 'Legal'), sp('HR', 'Human Resources'), sp('FIN', 'Finance team')];
  assert.deepEqual(rankSpaces(site).map((s) => s.key), ['FIN', 'LEGAL', 'EO', 'HR']);
  assert.deepEqual(rankSpaces(site.slice(0, 3)).map((s) => s.key), ['LEGAL', 'EO', 'HR'], 'the dev site on 23-nov: Legal');
  assert.deepEqual(rankSpaces([sp('ENG', 'Engineering'), sp('MAR', 'Marketing')]).map((s) => s.key), ['ENG', 'MAR']);
});

test('"Set up demo" writes the policy page in the first space that allows it, then updates the same page', async () => {
  const conf = new FakeConfluence();
  const { store, jira, setup } = await demoSite(conf);
  assert.ok(setup.ok && setup.policy?.ok);
  if (!setup.ok || !setup.policy?.ok) return;
  assert.equal(setup.policy.created, true);
  assert.equal(setup.policy.space, 'Finance', 'the read-only space was skipped');
  assert.equal(setup.policy.linkedSections, policySections().flatMap((c) => c.sections).length);
  const again = await setupSite(store, jira, NOW, conf);
  assert.ok(again.ok && again.policy?.ok && !again.policy.created);
  assert.equal(conf.creates, 1, 'no second page');
  assert.equal([...conf.pages.values()][0].version, 2);
});

test('a page the app lost track of is found again by its title, not duplicated', async () => {
  const conf = new FakeConfluence();
  await demoSite(conf);
  const fresh = new MemoryStore();   // as after a reinstall: the app's storage is empty
  const r = await publishPolicyPage(fresh, conf, NOW);
  assert.ok(r.ok && !r.created);
  assert.equal(conf.creates, 1);
});

test('without Confluence the demo still works and the gate shows rule numbers without links', async () => {
  const { store, jira, setup } = await demoSite(new FakeConfluence(true));
  assert.ok(setup.ok);
  if (!setup.ok) return;
  assert.equal(setup.policy?.ok, false);
  assert.ok(!('policyUrl' in (await canPayTool(store, { vendorId: 'V-ACME', iban: 'LT000', amount: 100 }, 'agent-a'))));
  const issues = await store.getDemoIssues();
  const view = await issueView(store, jira, issues['CR-1'], 'treasurer-1');
  assert.ok(view.kind === 'change' && view.model.signals.every((s) => !s.ruleUrl));
});

test('with the page, every answer links to its rule: agent, issue panel, payment file, explain-hold and the run validator', async () => {
  const { store, jira } = await demoSite(new FakeConfluence());
  const page = (await store.getPolicyPage())!;
  const acme = await store.getVendor('V-ACME');
  const held = await canPayTool(store, { vendorId: 'V-ACME', iban: acme!.vendor.verifiedIban, amount: 100 }, 'agent-a');
  assert.equal(held.decision, 'HOLD');
  assert.equal(held.policyUrl, `${page.url}#${encodeURIComponent(page.anchors['3.2'])}`);
  assert.match(held.text, /§3\.2 \(https:\/\/example\.atlassian\.net\/wiki\/.+#.+pg-s3-2\)/);

  const issues = await store.getDemoIssues();
  const view = await issueView(store, jira, issues['CR-1'], 'treasurer-1');
  assert.ok(view.kind === 'change');
  if (view.kind !== 'change') return;
  assert.ok(view.model.signals.length > 0);
  for (const s of view.model.signals) assert.ok(s.ruleUrl?.endsWith(`pg-s${s.rule.replace('§', '').replace('.', '-')}`), `${s.rule} → ${s.ruleUrl}`);
  assert.equal(view.policyUrl, page.url);

  const file = await checkPaymentFile(store, samplePaymentFile('csv'), 't');
  assert.ok(file.rows.every((r) => r.ruleUrl?.startsWith(page.url)));
  const why = await explainHold(store, 'V-ACME');
  assert.ok(why.found && why.signals.every((s) => s.policyUrl?.startsWith(page.url)));

  const run = await validateRun(store, [{ vendorId: 'V-ACME', iban: acme!.vendor.verifiedIban, amount: 100 }], 'cfo-1');
  assert.equal(run.result, false);
  assert.match(String(run.errorMessage), new RegExp(`Policy: ${page.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
});

test('installed in Jira only: Confluence says "not installed" and the demo says so in plain words, no raw error', async () => {
  class JiraOnly extends FakeConfluence {
    async listSpaces(): Promise<SpaceRef[]> { throw new Error('Confluence space list failed (403): {"code":403,"message":"The app is not installed on this instance"}'); }
  }
  const { setup } = await demoSite(new JiraOnly());
  assert.ok(setup.ok);
  if (!setup.ok) return;
  assert.equal(setup.policy?.ok, false);
  const msg = setup.policy && !setup.policy.ok ? setup.policy.message : '';
  assert.match(msg, /not installed in Confluence/);
  assert.ok(!/403|\{/.test(msg), msg);
});
