// The Import tab's "Load an example" (Kite Freight), from the fresh-eyes review that ran the code (26-nov).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import { checkIban, makeIban } from '../src/core/iban.ts';
import { VENDORS } from '../src/core/demo-data.ts';
import {
  canPayTool, checkPaymentFile, explainHold, findVendor, importSuppliers, listHeld, setupDemo,
} from '../src/forge/handlers.ts';
import {
  issueView, onIssueCreatedFor, recordStepFor, reportChange, sampleSupplierCsv, samplePaymentFile, setupSite,
} from '../src/forge/site.ts';

const NOW = '2026-12-07T09:00:00Z';
const JUDGE = '712020:11111111-2222-3333-4444-555555555555';

class FakeJira implements JiraPort {
  issues = new Map<string, { summary: string; description: string[]; props: Record<string, unknown> }>();
  async findProject(): Promise<ProjectRef> { return { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' }; }
  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[] }) {
    const key = `${input.project.key}-${this.issues.size + 1}`;
    this.issues.set(key, { summary: input.summary, description: input.description, props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])) });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) { this.issues.get(k)!.props[prop] = structuredClone(value); }
  async isAdmin(_accountId: string) { return true; }
}

async function demoSite() {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await setupSite(store, jira, NOW);
  assert.ok(r.ok);
  for (const k of r.created) await onIssueCreatedFor(store, jira, k, JUDGE, NOW);
  return { store, jira };
}
const row = () => sampleSupplierCsv().split('\n')[1].split(';');
const withCells = (patch: Record<number, string>) => {
  const cells = row();
  for (const [i, v] of Object.entries(patch)) cells[Number(i)] = v;
  return ['id;name;country;email;iban;phone', cells.join(';')].join('\n');
};

test('the example is valid test data: an 18-character NL IBAN with a good checksum, a .example domain, a phone, no demo account reused', () => {
  const [id, name, country, email, iban, phone] = row();
  const c = checkIban(iban);
  assert.ok(c.ok, JSON.stringify(c));
  assert.equal(iban.length, 18);
  assert.equal(c.country, country);
  assert.match(email, /@[a-z.]+\.example$/);
  assert.ok(phone.replace(/\D/g, '').length >= 6);
  assert.match(id, /^[A-Za-z0-9:._#-]{1,64}$/);
  assert.ok(name.endsWith('(demo)'));
  assert.ok(!VENDORS.some((v) => v.verifiedIban === iban), 'no clash with a demo account');
});

test('importing the example a second time changes nothing', async () => {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  await importSuppliers(s, sampleSupplierCsv(), 'judge', NOW);
  const r = await importSuppliers(s, sampleSupplierCsv(), 'judge', NOW);
  assert.deepEqual(r.created, []);
  assert.equal(r.unchanged, 1);
  assert.deepEqual(r.needsVerifiedChange, []);
  assert.deepEqual(r.rejected, []);
});

test('the example is found by ID and by name, and every demo supplier is still found by its own name', async () => {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  await importSuppliers(s, sampleSupplierCsv(), 'j', NOW);
  for (const q of ['V-KITE', 'v_kite', 'Kite Freight B.V. (demo)', 'Kite Freight', 'kite freight bv', 'Kite', 'Freight']) {
    assert.equal((await findVendor(s, q)).rec?.vendor.id, 'V-KITE', q);
  }
  for (const v of VENDORS) {
    const name = v.name.replace(' (demo)', '');
    assert.equal((await findVendor(s, name)).rec?.vendor.id, v.id, name);
  }
});

test('why the README asks to keep the name unique: an edited example named like a demo supplier makes that name ambiguous (BLOCK, never a guess)', async () => {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  const r = await importSuppliers(s, withCells({ 1: 'Acme Supplies S.L. (demo)' }), 'j', NOW);
  assert.deepEqual(r.created, ['V-KITE']);
  const acme = VENDORS.find((v) => v.id === 'V-ACME')!;
  const ask = await canPayTool(s, { vendorId: 'Acme Supplies', iban: acme.verifiedIban, amount: 100 }, 'judge-agent', NOW);
  assert.equal(ask.decision, 'BLOCK');
  assert.match(ask.text, /Several suppliers match/);
});

test('in a payment file the example gets PAY by its IBAN (spaced or not), and the sample files give the same answers as before', async () => {
  const { store } = await demoSite();
  const before = { csv: await checkPaymentFile(store, samplePaymentFile('csv'), JUDGE), xml: await checkPaymentFile(store, samplePaymentFile('pain.001'), JUDGE) };
  await importSuppliers(store, sampleSupplierCsv(), JUDGE, NOW);
  const after = { csv: await checkPaymentFile(store, samplePaymentFile('csv'), JUDGE), xml: await checkPaymentFile(store, samplePaymentFile('pain.001'), JUDGE) };
  assert.deepEqual(after.csv.summary, before.csv.summary);
  assert.deepEqual(after.xml.summary, before.xml.summary);
  const iban = row()[4];
  const own = await checkPaymentFile(store, `name;iban;amount;currency\nKite Freight;${iban};4000.00;EUR`, JUDGE);
  assert.equal(own.rows[0].vendorId, 'V-KITE');
  assert.equal(own.rows[0].decision, 'PAY');
  const spaced = iban.replace(/(.{4})/g, '$1 ').trim();
  const own2 = await checkPaymentFile(store, `name;iban;amount;currency\nKite Freight;${spaced};4000.00;EUR`, JUDGE);
  assert.equal(own2.rows[0].decision, 'PAY');
});

test('a change for the example stays on hold: the Demo personas only act on the demo\'s own suppliers, and "Set up demo" never touches it', async () => {
  const { store, jira } = await demoSite();
  await importSuppliers(store, sampleSupplierCsv(), JUDGE, NOW);
  const rc = await reportChange(store, jira, {
    vendorId: 'V-KITE', newIban: 'GB82 WEST 1234 5698 7654 32', senderEmail: 'accounts@kitefreight-billing.example',
    message: 'Urgent: after an audit our bank account changed. Please pay the open invoice to the new account today.',
    phoneInRequest: '+44 7700 900123', vopResult: 'no_match',
  }, JUDGE, NOW);
  assert.ok(rc.ok, JSON.stringify(rc));
  const view = await issueView(store, jira, rc.issueKey!, JUDGE);
  assert.ok(view.kind === 'change');
  assert.equal(view.demo, false);
  assert.deepEqual(view.personas, [], 'no Demo personas box on a supplier the judge imported');
  assert.deepEqual(view.model.actions, [], 'the requester gets no step on their own request');
  for (const persona of ['demo-treasury', 'demo-owner', 'demo-controller', 'demo-cfo']) {
    const v = await issueView(store, jira, rc.issueKey!, JUDGE, persona);
    assert.ok(v.kind === 'change');
    assert.deepEqual(v.model.actions, [], `acting as ${persona} is ignored here`);
    const step = await recordStepFor(store, jira, rc.issueKey!, { kind: 'callback', phoneUsed: '+31 20 000 0606', confirmed: false }, JUDGE, NOW, persona);
    assert.equal(step.ok, false);
  }
  await setupSite(store, jira, NOW);
  assert.ok((await listHeld(store)).some((h) => h.vendorId === 'V-KITE'), '"Set up demo" resets the demo, not the judge\'s own supplier');
  const again = await reportChange(store, jira, { vendorId: 'V-KITE', newIban: makeIban('NL', 'DEMO0000000808'), senderEmail: 'a@kitefreight.example', message: 'x' }, JUDGE, NOW);
  assert.equal(again.ok, false, 'one open change per supplier');
  const ex = await explainHold(store, 'Kite Freight');
  assert.ok(ex.found && ex.onHold);
});
