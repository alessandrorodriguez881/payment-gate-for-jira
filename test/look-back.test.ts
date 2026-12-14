// "Look back: the last 90 days" (14-dec): recent tickets that give a new account for a known supplier, and
// whether anyone logged them in the gate. Read-only, as the person; no account sent to Jira; masked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import { onChangeRequest, setupDemo } from '../src/forge/handlers.ts';
import { LOOK_BACK_JQL, LOOK_BACK_MAX, lookBack } from '../src/forge/look-back.ts';
import type { IssueHit, JiraPort } from '../src/forge/jira.ts';
import { VENDORS } from '../src/core/demo-data.ts';
import { TRY_IT_TICKET } from '../src/forge/site.ts';
import { makeIban } from '../src/core/iban.ts';

const NOW = '2026-12-14T09:00:00Z';
const luma = VENDORS.find((v) => v.id === 'V-LUMA')!;
const grouped = (iban: string) => iban.replace(/(.{4})/g, '$1 ').trim();
const FRAUD = makeIban('GB', 'WEST12345698765432');
const OTHER = makeIban('FR', '30006000011234567890189');
const ORBIS_NEW = makeIban('FR', '30006000019999999999999');

function fakeJira(hits: IssueHit[] | Error, props: Record<string, unknown> = {}) {
  const searches: { jql: string; max: number }[] = [];
  const jira = {
    searchIssues: async (jql: string, max: number) => { searches.push({ jql, max }); if (hits instanceof Error) throw hits; return structuredClone(hits); },
    getProperty: async (key: string) => structuredClone(props[key]),
  } as unknown as JiraPort;
  return { jira, searches };
}

test('look back: a ticket nobody logged comes first, a logged one says so, and an invoice with the account on file is not listed', async () => {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  await onChangeRequest(store, 'PAY-23', { id: 'PAY-23', vendorId: 'V-LUMA', newIban: FRAUD, senderEmail: 'accounts@lumaprint-billing.example', receivedAt: NOW, message: 'pay today', vopResult: 'no_match' }, 'you', NOW);
  const { jira, searches } = fakeJira([
    { id: '1', key: 'PAY-23', summary: 'Fwd: Change of bank details', text: `From: Luma Print Accounts <accounts@lumaprint-billing.example>\nLuma Print: new IBAN ${grouped(FRAUD)}` },
    { id: '2', key: 'PAY-2', summary: 'Luma Print: please use our new account', text: `Luma Print here. Please pay invoice 77 to ${grouped(OTHER)} from now on.` },
    { id: '3', key: 'PAY-8', summary: 'Luma Print: approve the November print invoice (demo)', text: `Invoice from Luma Print, to be paid to ${grouped(luma.verifiedIban)} as usual.` },
    { id: '4', key: 'PAY-3', summary: 'Bank-detail change: Acme Supplies S.L. (demo) (CR-1)', text: 'New account: LT•• •••• 0666 (the full IBAN is kept only in the app).' },
    { id: '5', key: 'SD-9', summary: `Orbis Facility Services: new bank ${ORBIS_NEW}`, text: `Orbis Facility Services: our bank changed, new IBAN ${ORBIS_NEW}.` },
    // Logged before a demo reset: the app's records start again, the issue still says so.
    { id: '6', key: 'PAY-16', summary: 'Fwd: Change of bank details', text: `Luma Print: new IBAN ${grouped(FRAUD)}` },
  ], { 'PAY-16': { state: 'NOT_APPLIED', supplier: luma.name } });
  const r = await lookBack(store, jira);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(searches, [{ jql: LOOK_BACK_JQL, max: LOOK_BACK_MAX + 1 }], 'one search, for recent issues only: no account is sent to Jira');
  assert.deepEqual(r.rows.map((x) => [x.key, x.state]), [['PAY-2', 'NOT_LOGGED'], ['SD-9', 'NOT_LOGGED'], ['PAY-23', 'ON_HOLD'], ['PAY-16', 'EARLIER']]);
  assert.equal(r.checked, 6);
  assert.match(r.rows[3].note, /demo was reset/);
  assert.ok(r.rows[0].title.startsWith('PAY-2 '), 'each row names its issue');
  assert.equal(r.capped, false);
  const text = JSON.stringify(r.rows);
  for (const iban of [FRAUD, OTHER, ORBIS_NEW]) assert.ok(!text.includes(iban), 'accounts are shown masked, also in a title');
  assert.match(r.rows[0].note, /Nobody logged it in the gate/);
  assert.equal(r.rows[1].title.includes('FR••'), true);
});

test('look back: a failed search says so, and Forge\'s request for consent is passed on', async () => {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  const failed = await lookBack(store, fakeJira(new Error('Jira search failed (500)')).jira);
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.match(failed.message, /Jira did not answer the search/);
  const consent = Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' });
  await assert.rejects(lookBack(store, fakeJira(consent).jira), /Authentication Required/);
});

test('look back, as the README tells judges: the "Try it" ticket reads Not logged, and On hold once it is logged', async () => {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  const hit: IssueHit = { id: '9', key: 'PAY-9', summary: TRY_IT_TICKET.summary, text: `${TRY_IT_TICKET.summary}\n${TRY_IT_TICKET.description.join('\n')}` };
  const before = await lookBack(store, fakeJira([hit]).jira);
  assert.ok(before.ok);
  if (!before.ok) return;
  assert.deepEqual(before.rows.map((x) => [x.key, x.supplier, x.state]), [['PAY-9', luma.name, 'NOT_LOGGED']]);
  await onChangeRequest(store, 'PAY-9', { id: 'PAY-9', vendorId: 'V-LUMA', newIban: FRAUD, senderEmail: 'accounts@lumaprint-billing.example', receivedAt: NOW, message: 'pay today', vopResult: 'no_match' }, 'you', NOW);
  const after = await lookBack(store, fakeJira([hit]).jira);
  assert.ok(after.ok);
  if (after.ok) assert.deepEqual(after.rows.map((x) => [x.key, x.state]), [['PAY-9', 'ON_HOLD']]);
});

test('look back: "only the newest 100" only when there were more, and every status is read, not just the first ones', async () => {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  const plain = (n: number): IssueHit[] => Array.from({ length: n }, (_, i) => ({ id: String(i), key: `PAY-${1000 + i}`, summary: 'Office move', text: 'Nothing about bank accounts.' }));
  const exactly = await lookBack(store, fakeJira(plain(100)).jira);
  assert.ok(exactly.ok && !exactly.capped && exactly.checked === 100);
  const more = await lookBack(store, fakeJira(plain(101)).jira);
  assert.ok(more.ok && more.capped && more.checked === 100);
  const logged = Array.from({ length: 40 }, (_, i): IssueHit => ({ id: `L${i}`, key: `PAY-${2000 + i}`, summary: 'Fwd: Change of bank details', text: `Luma Print: new IBAN ${grouped(FRAUD)}` }));
  const props = Object.fromEntries(logged.map((h) => [h.key, { state: 'NOT_APPLIED', supplier: luma.name }]));
  const r = await lookBack(store, fakeJira(logged, props).jira);
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.rows.filter((x) => x.state === 'EARLIER').length, 40, 'all 40 read, past the first 30');
});
