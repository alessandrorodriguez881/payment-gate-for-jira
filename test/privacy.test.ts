// The weekly personal data report (20-dec, src/forge/privacy.ts): the Atlassian account ids the app keeps
// are reported once each, and a closed one is erased wherever the app stored it. The store is laid out
// under the keys the Forge store uses (kvs-store.ts), after a busy morning on a demo site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MemoryStore } from '../src/forge/store.ts';
import { importSuppliers, onChangeRequest, recordStep, setupDemo } from '../src/forge/handlers.ts';
import { approveFile, approveRelease } from '../src/forge/releases.ts';
import { samplePaymentFile } from '../src/forge/site.ts';
import { setAgentLimit } from '../src/forge/agent-limit.ts';
import { verifyText, type Release } from '../src/core/release.ts';
import { accountIdsIn, accountsToReport, reportPersonalData, type AccountUpdate, type Entry, type PrivacyStorage, type ReportedAccount } from '../src/forge/privacy.ts';
// @ts-ignore: plain ES module script, no types
import { judgeManifest } from '../scripts/judge-manifest.mjs';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';

const CLERK = '712020:0d5c8a0e-1234-4abc-9def-0123456789ab';
const TREASURY = '5b10ac8d82e05b22cc7d4ef5';
const ADMIN = '557058:11111111-2222-4333-8444-555555555555';
const AGENT = '712020:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const at = (m: number) => `2026-12-19T09:${String(m).padStart(2, '0')}:00.000Z`;
const NOW = '2026-12-20T12:00:00.000Z';
const DAY = '2026-12-19';

/** A storage over a map, as kvsPrivacyStorage is over Forge's store. */
class MapStorage implements PrivacyStorage {
  map = new Map<string, unknown>();
  writes = 0;
  constructor(entries: Entry[]) { for (const e of entries) this.map.set(e.key, structuredClone(e.value)); }
  async list() { return [...this.map].map(([key, value]) => ({ key, value: structuredClone(value) })); }
  async rewrite(key: string, fn: (v: unknown) => unknown) {
    if (!this.map.has(key)) return false;
    const before = this.map.get(key);
    const after = fn(structuredClone(before));
    if (JSON.stringify(after) === JSON.stringify(before)) return false;
    this.map.set(key, after);
    this.writes++;
    return true;
  }
  async delete(key: string) { this.map.delete(key); }
  text() { return JSON.stringify([...this.map]); }
}

/** A morning on a demo site: a request, a call-back, an import, a signed file, a limit and an agent's day. */
async function busySite() {
  const store = new MemoryStore();
  await setupDemo(store, at(0));
  const acme = VENDORS.find((v) => v.id === 'V-ACME')!;
  const cr1 = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req;
  await onChangeRequest(store, 'PAY-1', cr1, CLERK, at(1));
  assert.ok((await recordStep(store, 'V-ACME', { kind: 'callback', phoneUsed: acme.phoneOnFile, confirmed: true }, TREASURY, at(2))).ok);
  await importSuppliers(store, 'id;name;country;email;iban;phone\nS-1;Real Supplier;ES;ap@real.example;ES9121000418450200051332;+34 600 000 000', ADMIN, at(3));
  const first = await approveFile(store, samplePaymentFile('csv'), CLERK, at(4));
  assert.ok(first.ok);
  const second = await approveRelease(store, first.release.id, CLERK, at(5), 'demo-cfo');
  assert.ok(second.ok, 'message' in second ? second.message : '');
  assert.equal((await setAgentLimit(store, '10000', ADMIN, at(6))).ok, true);
  await store.putMandate(AGENT, 5000);
  await store.addMandateUsed(AGENT, DAY, 1200, { ref: 'LP-2291', vendorId: 'V-ACME', account: 'GB82 •••• 5432', amount: 1200 });
  return { store, releaseId: first.release.id };
}

/** The memory store under the Forge store's keys (kvs-store.ts), with an agent trail marker. */
function entriesOf(s: MemoryStore): Entry[] {
  return [
    ...[...s.vendors].map(([id, value]) => ({ key: `vendor:${id}`, value })),
    ...[...s.releases].map(([id, value]) => ({ key: `release:${id}`, value })),
    ...[...s.records].map(([ref, value]) => ({ key: `ref:${ref}`, value })),
    ...[...s.refs].map(([issue, value]) => ({ key: `issue:${issue}`, value })),
    ...[...s.mandates].map(([id, value]) => ({ key: id === '*' ? 'mandate:default' : `mandate:agent:${id}`, value })),
    { key: 'mandate:used', value: s.used },
    { key: 'mandate:changes', value: s.mandateChanges },
    { key: 'payments', value: s.payments },
    { key: 'demo:issues', value: s.demoIssues },
    { key: `agent-trail:${DAY}:PAY-1:${AGENT}`, value: DAY },
  ];
}

/** Atlassian's report, faked: remembers what it was asked and answers with the given updates. */
function fakeReport(updates: AccountUpdate[]) {
  const asked: ReportedAccount[][] = [];
  const report = async (accounts: ReportedAccount[]) => { asked.push(structuredClone(accounts)); return updates; };
  return { asked, report };
}

test('every account id the app keeps is reported once, with the newest time of the records that hold it', async () => {
  const { store } = await busySite();
  const accounts = accountsToReport(entriesOf(store), NOW);
  assert.deepEqual(accounts.map((a) => a.accountId).sort(), [ADMIN, TREASURY, CLERK, AGENT].sort());
  const of = (id: string) => accounts.find((a) => a.accountId === id)!.updatedAt;
  assert.equal(of(ADMIN), at(6), 'the newest record that names the admin: the limit change');
  assert.equal(of(AGENT), NOW, "no record that names the agent has a time: the report's own");
  for (const a of accounts) assert.match(a.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
});

test('only account ids: hashes, IBANs, references, demo personas and long numbers are not accounts', () => {
  const sha = 'b6c9e5a1d2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9';
  const value = {
    sha256: sha, iban: 'AD1200012030200359100100', hu: 'HU42117730161111101800000000', digits: '000000000000000000000001',
    by: 'demo-cfo', owner: 'owner-v-acme', ref: '0d5c8a0e-1234-4abc-9def-0123456789ab', release: 'R-20261219-a1b2c3',
  };
  assert.deepEqual(accountIdsIn({ key: 'ref:0d5c8a0e-1234-4abc-9def-0123456789ab', value }), []);
  // In a key, inside an object key, and inside the JSON pair that names an agent's invoice.
  assert.deepEqual(accountIdsIn({ key: `mandate:agent:${AGENT}`, value: 1 }), [AGENT]);
  assert.deepEqual(accountIdsIn({ key: 'mandate:used', value: { byAgent: { [TREASURY]: 3 }, invoices: { [JSON.stringify([CLERK, 'LP-1'])]: {} } } }).sort(), [TREASURY, CLERK].sort());
});

test('a closed account is erased wherever the app kept it; the other accounts stay as they were', async () => {
  const { store, releaseId } = await busySite();
  const storage = new MapStorage(entriesOf(store));
  const signed = storage.map.get(`release:${releaseId}`) as Release;
  assert.ok(verifyText(signed.statement!, signed.signature!, signed.publicPem!), 'signed before the report');
  const holding = [...storage.map].filter(([, v]) => JSON.stringify(v).includes(CLERK)).map(([k]) => k);
  assert.ok(holding.length >= 2 && holding.includes(`release:${releaseId}`), holding.join(', '));

  const { asked, report } = fakeReport([{ accountId: CLERK, status: 'closed' }, { accountId: TREASURY, status: 'updated' }]);
  const r = await reportPersonalData(storage, report, NOW, () => 'closed-account-0000beef');
  assert.equal(asked.length, 1, 'one report a run');
  assert.equal(asked[0].length, 4);
  assert.deepEqual(r, { reported: 4, closed: 1, changed: holding.length, deleted: 0 }, 'every record that held it is rewritten');
  assert.ok(Object.values(r).every((n) => typeof n === 'number'), 'counts only: the log line names nobody');

  const text = storage.text();
  assert.ok(!text.includes(CLERK), 'the closed account is nowhere');
  assert.ok(text.includes('closed-account-0000beef'));
  for (const id of [TREASURY, ADMIN, AGENT]) assert.ok(text.includes(id), `${id} stays`);
  // The signed statement named the approver: it no longer verifies, so the file must be approved again.
  const after = storage.map.get(`release:${releaseId}`) as Release;
  assert.ok(after.statement!.includes('closed-account-0000beef'));
  assert.equal(verifyText(after.statement!, after.signature!, after.publicPem!), false);
});

test("a closed AI agent's account takes its own keys with it, and its day keeps the totals", async () => {
  const { store } = await busySite();
  const storage = new MapStorage(entriesOf(store));
  const { report } = fakeReport([{ accountId: AGENT, status: 'closed' }]);
  const r = await reportPersonalData(storage, report, NOW, () => 'closed-account-0000cafe');
  assert.equal(r.closed, 1);
  assert.equal(r.deleted, 2, "the agent's own limit and its trail marker");
  assert.ok(!storage.map.has(`mandate:agent:${AGENT}`));
  assert.ok(![...storage.map.keys()].some((k) => k.includes(AGENT)));
  const used = storage.map.get('mandate:used') as { day: string; byAgent: Record<string, number>; invoices: Record<string, unknown> };
  assert.deepEqual(used.byAgent, { 'closed-account-0000cafe': 1200 });
  assert.deepEqual(Object.keys(used.invoices), [JSON.stringify(['closed-account-0000cafe', 'LP-2291'])]);
  assert.ok(!storage.text().includes(AGENT));
});

test('two closed accounts stay two people; an answer about an account the app did not report changes nothing', async () => {
  const { store } = await busySite();
  const storage = new MapStorage(entriesOf(store));
  let n = 0;
  const { report } = fakeReport([
    { accountId: CLERK, status: 'closed' }, { accountId: TREASURY, status: 'closed' },
    { accountId: '712020:99999999-9999-4999-8999-999999999999', status: 'closed' },
  ]);
  const r = await reportPersonalData(storage, report, NOW, () => `closed-account-${String(++n).padStart(8, '0')}`);
  assert.equal(r.closed, 2);
  const text = storage.text();
  assert.ok(text.includes('closed-account-00000001') && text.includes('closed-account-00000002'));
  assert.ok(!text.includes('closed-account-00000003'), 'no placeholder for an account the app does not keep');
});

test('with no account ids stored, Atlassian is not asked; with nothing closed, nothing is written', async () => {
  const empty = new MapStorage([{ key: 'payments', value: [] }]);
  const none = fakeReport([]);
  assert.deepEqual(await reportPersonalData(empty, none.report, NOW), { reported: 0, closed: 0, changed: 0, deleted: 0 });
  assert.equal(none.asked.length, 0);

  const { store } = await busySite();
  const storage = new MapStorage(entriesOf(store));
  const r = await reportPersonalData(storage, fakeReport([{ accountId: CLERK, status: 'updated' }]).report, NOW);
  assert.deepEqual(r, { reported: 4, closed: 0, changed: 0, deleted: 0 });
  assert.equal(storage.writes, 0);
});

test('the weekly trigger and its scope are in the manifest, and in the builds the judges and Marketplace get', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  for (const text of [manifest, judgeManifest(manifest)]) {
    assert.match(text, /scheduledTrigger:\n(?:\s*#.*\n)*\s+- key: personal-data-report\n\s+function: privacy-report-fn\n\s+interval: week\n/);
    assert.match(text, /- key: privacy-report-fn\n\s+handler: index\.privacyReport\n/);
    assert.match(text, /\n\s+- report:personal-data\n/);
  }
});
