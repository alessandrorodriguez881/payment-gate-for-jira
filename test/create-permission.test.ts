// Security review (19-dec): "Report a change" and "Create the payment run" create a Jira issue as the app,
// so the gate first asks Jira, as the person, whether they may create issues in that project. A person
// Jira would not let create one gets no issue and no hold; if Jira cannot answer, nothing is created.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import { CANNOT_CREATE, onIssueCreatedFor, reportChange, runFromFile, samplePaymentFile, setupSite } from '../src/forge/site.ts';
import { makeIban } from '../src/core/iban.ts';

const NOW = '2026-12-19T20:00:00Z';

class FakeJira implements JiraPort {
  issues = new Map<string, { summary: string; props: Record<string, unknown> }>();
  /** What Jira answers for the person: yes, no, an error, or Forge's consent request. */
  answer: 'yes' | 'no' | 'error' | 'consent' = 'yes';
  asked: string[] = [];
  async findProject(): Promise<ProjectRef> { return { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' }; }
  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[] }) {
    const key = `${input.project.key}-${this.issues.size + 1}`;
    this.issues.set(key, { summary: input.summary, props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])) });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) { this.issues.get(k)!.props[prop] = structuredClone(value); }
  async isAdmin(_accountId: string) { return true; }
  async canCreateIn(projectKey: string) {
    this.asked.push(projectKey);
    if (this.answer === 'error') throw new Error('Jira permission check failed (500)');
    if (this.answer === 'consent') throw Object.assign(new Error('Authentication required'), { name: 'NEEDS_AUTHENTICATION_ERR' });
    return this.answer === 'yes';
  }
}

async function demoSite() {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await setupSite(store, jira, NOW);
  assert.ok(r.ok);
  for (const k of r.created) await onIssueCreatedFor(store, jira, k, 'app-user', NOW);
  return { store, jira };
}

const luma = {
  vendorId: 'V-LUMA', newIban: makeIban('IT', 'X' + '99999' + '04100' + '000000000041'),
  senderEmail: 'amministrazione@lumaprint.example', message: 'New account for the next payments.',
};

test('create permission: a person Jira would not let create issues in PAY gets no request issue and no hold', async () => {
  const { store, jira } = await demoSite();
  const before = jira.issues.size;
  jira.answer = 'no';
  const r = await reportChange(store, jira, luma, 'no-create-person', NOW);
  assert.equal(r.ok, false);
  assert.equal((r as { message: string }).message, CANNOT_CREATE('PAY'));
  assert.deepEqual(jira.asked, ['PAY']);
  assert.equal(jira.issues.size, before, 'no issue was created');
  assert.equal((await store.getVendor('V-LUMA'))?.pending, undefined, 'Luma was not put on hold');
});

test('create permission: a person Jira would not let create issues in PAY gets no payment-run issue', async () => {
  const { store, jira } = await demoSite();
  const before = jira.issues.size;
  jira.answer = 'no';
  const r = await runFromFile(store, jira, samplePaymentFile('pain.001'), 'no-create-person', NOW);
  assert.equal(r.ok, false);
  assert.match((r as { message: string }).message, /"Create work items" permission in PAY/);
  assert.equal(jira.issues.size, before);
});

test('create permission: with the permission, both create their issue as before', async () => {
  const { store, jira } = await demoSite();
  const before = jira.issues.size;
  const report = await reportChange(store, jira, luma, 'clerk-1', NOW);
  assert.equal(report.ok, true);
  const run = await runFromFile(store, jira, samplePaymentFile('pain.001'), 'clerk-1', NOW);
  assert.equal(run.ok, true);
  assert.equal(jira.issues.size, before + 2);
  assert.deepEqual(jira.asked, ['PAY', 'PAY']);
});

test('create permission: if Jira cannot answer, nothing is created (fail closed)', async () => {
  const { store, jira } = await demoSite();
  const before = jira.issues.size;
  jira.answer = 'error';
  const report = await reportChange(store, jira, luma, 'clerk-1', NOW);
  const run = await runFromFile(store, jira, samplePaymentFile('pain.001'), 'clerk-1', NOW);
  for (const r of [report, run]) {
    assert.equal(r.ok, false);
    assert.match((r as { message: string }).message, /could not say whether you can create issues in PAY, so nothing was created/);
  }
  assert.equal(jira.issues.size, before);
  assert.equal((await store.getVendor('V-LUMA'))?.pending, undefined);
});

test('create permission: Forge\'s consent request is passed on, so the page shows "Allow access"', async () => {
  const { store, jira } = await demoSite();
  const before = jira.issues.size;
  jira.answer = 'consent';
  await assert.rejects(reportChange(store, jira, luma, 'clerk-1', NOW), { name: 'NEEDS_AUTHENTICATION_ERR' });
  await assert.rejects(runFromFile(store, jira, samplePaymentFile('pain.001'), 'clerk-1', NOW), { name: 'NEEDS_AUTHENTICATION_ERR' });
  assert.equal(jira.issues.size, before);
});
