// The second fresh-eyes review of 10-dec, one test per finding fixed in the code: the sender of a
// forwarded email and of a reply, a hold whose ticket was not taken in, a payment line to an account two
// suppliers share, the real Jira adapter's comments and transitions, and "Done" in other languages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import type { Note } from '../src/forge/issue-notes.ts';
import { STATUS_PROP } from '../src/forge/issue-notes.ts';
import { pickDoneTransition } from '../src/forge/adf.ts';
import { draftFromText } from '../src/core/request-draft.ts';
import { matchSuppliers } from '../src/core/payment-file.ts';
import { normalizeIban } from '../src/core/iban.ts';
import type { VendorState } from '../src/core/gate.ts';
import { appIssue, issueView, reportFromIssue, setupSite } from '../src/forge/site.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';

const NOW = '2026-12-10T19:00:00Z';
const LATER = '2026-12-10T19:05:00Z';
const ACCOUNT = '712020:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const LUMA_NEW = 'GB82 WEST 1234 5698 7654 32';

class FakeJira implements JiraPort {
  issues = new Map<string, { text: string; props: Record<string, unknown>; comments: Note[] }>();
  project: ProjectRef = { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' };
  async findProject() { return this.project; }
  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[] }) {
    const key = `${input.project.key}-${this.issues.size + 1}`;
    this.issues.set(key, { text: `${input.summary}\n${input.description.join('\n')}`, props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])), comments: [] });
    return key;
  }
  ticket(text: string) {
    const key = `SD-${this.issues.size + 1}`;
    this.issues.set(key, { text, props: {}, comments: [] });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) { this.issues.get(k)!.props[prop] = structuredClone(value); }
  async isAdmin() { return true; }
  async addComment(k: string, note: Note) { this.issues.get(k)!.comments.push(structuredClone(note)); }
  async closeIssue() { return true; }
  async getIssueText(k: string) { return this.issues.get(k)?.text; }
}

const plain = (n: Note) => n.map((p) => p.map((x) => (typeof x === 'string' ? x : '@')).join('')).join('\n');

test('a forwarded "From:" line gives the address in < >, never an address shown in the name before it', () => {
  const spoof = [
    'Fwd: Change of bank details',
    '---------- Forwarded message ---------',
    'From: accounts@lumaprint.example <accounts@lumaprint-billing.example>',
    `Please pay the open invoice to the new account today. New IBAN: ${LUMA_NEW}`,
  ].join('\n');
  const d = draftFromText(spoof, VENDORS);
  assert.equal(d.senderEmail, 'accounts@lumaprint-billing.example', 'the look-alike address, so it stays a warning sign');
  assert.match(d.senderWhy, /shows another address \(accounts@lumaprint\.example\), a common trick/);
  assert.match(d.supplierWhy!, /the sender's domain looks like Luma Print S\.r\.l\. \(demo\)'s/);
  // Two addresses and none in < >: nothing is guessed.
  const two = draftFromText(`Fwd: x\nFrom: accounts@lumaprint.example accounts@lumaprint-billing.example\nIBAN ${LUMA_NEW}`, VENDORS);
  assert.equal(two.senderEmail, undefined);
  assert.match(two.senderWhy, /more than one address/);
});

test('in a reply, the quoted "From:" of the real supplier is not the sender, and no reason says "sent from"', () => {
  // A fraudster answers an old thread from a look-alike domain: the real supplier's header is quoted below.
  const reply = [
    'RE: Invoice 2026-118',
    'Hello, after an audit our bank account changed. Please pay the open invoice today.',
    `New IBAN: ${LUMA_NEW}`,
    '',
    'From: Luma Print <accounts@lumaprint.example>',
    'Sent: Monday, 7 December 2026 09:12',
    'Subject: Invoice 2026-118',
  ].join('\n');
  const d = draftFromText(reply, VENDORS);
  assert.equal(d.vendorId, 'V-LUMA', 'still found by its name');
  assert.equal(d.senderEmail, undefined, 'the quoted header is not the email that reached you');
  assert.match(d.senderWhy, /not in a forwarded email, so it may belong to an earlier, quoted email/);
  assert.doesNotMatch(d.supplierWhy!, /domain on file|sent from/);
  // A forwarded email from the real domain says where the reason comes from, and never "sent from".
  const known = draftFromText(`Fwd: x\n---------- Forwarded message ---------\nFrom: Luma <accounts@lumaprint.example>\nIBAN ${LUMA_NEW}`, VENDORS);
  assert.match(known.supplierWhy!, /the "From:" line gives Luma Print S\.r\.l\. \(demo\)'s domain on file/);
  assert.doesNotMatch(known.supplierWhy!, /sent from/);
});

test('a supplier held from a ticket whose take-in failed is finished from that ticket, not stuck', async () => {
  const store = new MemoryStore();
  const jira = new FakeJira();
  assert.ok((await setupSite(store, jira, NOW)).ok);
  const key = jira.ticket(`Luma Print: please pay the new account today. IBAN ${LUMA_NEW}`);
  const form = { vendorId: 'V-LUMA', newIban: LUMA_NEW, senderEmail: 'accounts@lumaprint-billing.example', message: 'Please pay the new account today.', vopResult: 'not_available' as const };
  // The hold is written, then storage refuses the write that takes the ticket in (a 429, a timeout).
  const flaky = Object.create(store) as MemoryStore;
  flaky.putIssueRecord = async () => { throw new Error('storage: 429 Too Many Requests'); };
  await assert.rejects(reportFromIssue(flaky, jira, key, form, ACCOUNT, NOW));
  assert.equal((await store.getVendor('V-LUMA'))!.pending?.issueKey, key, 'the supplier is on hold from this ticket');
  assert.equal((await appIssue(store, jira, key)).kind, 'none', 'but the ticket is not tracked yet');
  // Logging it again finishes the take-in with the request on hold (before: "already has an open change").
  const again = await reportFromIssue(store, jira, key, { ...form, newIban: 'DE89 3704 0044 0532 0130 00' }, ACCOUNT, LATER);
  assert.equal(again.ok, true);
  assert.equal((await appIssue(store, jira, key)).kind, 'request');
  assert.equal((await store.getVendor('V-LUMA'))!.pending!.request.newIban, normalizeIban(LUMA_NEW), 'what is on hold counts, not what was typed again');
  assert.equal(jira.issues.get(key)!.comments.filter((n) => /ON HOLD/.test(plain(n))).length, 1, 'one hold comment');
  assert.ok(jira.issues.get(key)!.props[STATUS_PROP]);
  const v = await issueView(store, jira, key, ACCOUNT, 'demo-treasury');
  assert.ok(v.kind === 'change' && v.model.actions.length > 0, 'another person can do the next step here');
});

test('a payment line with no supplier, to an account two suppliers share, lands on the one on hold', () => {
  const acme = VENDORS.find((v) => v.id === 'V-ACME')!;
  const nord = VENDORS.find((v) => v.id === 'V-NORD')!;
  const shared = nord.verifiedIban;
  const nordChange = CHANGE_REQUESTS.find((c) => c.req.vendorId === 'V-NORD')!.req;
  const states: VendorState[] = [
    { vendor: { ...acme, verifiedIban: shared }, rejectedIbans: [] },   // Acme verified Nordlicht's account (factoring, §2.7)
    { vendor: nord, rejectedIbans: [], pending: { request: nordChange, status: { state: 'ON_HOLD', missing: ['Call-back'], violations: [] } } },
  ];
  const [line] = matchSuppliers([{ line: 2, vendorId: '', iban: normalizeIban(shared), amount: 1200, currency: 'EUR' }], states);
  assert.equal(line.vendorId, 'V-NORD', 'the held supplier, so the line is held; before, Acme, and it paid');
});

// The real adapter needs the Forge SDK (npm install); without it (GitHub Actions installs nothing) this test is skipped.
const sdk = await import('@forge/api').then(() => true, () => false);
test('the real Jira adapter posts the app\'s comments as internal and closes through "Resolve", never "Cancel request"', { skip: sdk ? false : 'needs npm install (@forge/api)' }, async () => {
  const { ForgeJira } = await import('../src/forge/jira.ts');
  const calls: { path: string; method: string; body?: string }[] = [];
  const g = globalThis as unknown as { __forge_fetch__?: unknown };
  const before = g.__forge_fetch__;
  g.__forge_fetch__ = async (_meta: unknown, path: unknown, init?: { method?: string; body?: string }) => {
    const p = typeof path === 'string' ? path : String((path as { value?: string })?.value ?? path);
    const method = init?.method ?? 'GET';
    calls.push({ path: p, method, body: init?.body });
    if (p.endsWith('/transitions') && method === 'GET') {
      return new Response(JSON.stringify({ transitions: [
        { id: '11', name: 'Cancel request', to: { statusCategory: { key: 'done' } } },
        { id: '21', name: 'Resolve this issue', to: { statusCategory: { key: 'done' } } },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(null, { status: 204 });
  };
  try {
    const jira = new ForgeJira();
    await jira.addComment('SD-7', [['Payment Gate: a test.']]);
    const posted = calls.find((c) => c.path.endsWith('/comment'))!;
    assert.equal(posted.method, 'POST');
    assert.deepEqual(JSON.parse(posted.body!).properties, [{ key: 'sd.public.comment', value: { internal: true } }]);
    assert.equal(await jira.closeIssue('SD-7'), true);
    const moved = calls.find((c) => c.path.endsWith('/transitions') && c.method === 'POST')!;
    assert.deepEqual(JSON.parse(moved.body!), { transition: { id: '21' } });
  } finally {
    g.__forge_fetch__ = before;
  }
});

test('a finished change also closes through "Hecho", "Erledigt" or the only way into a done status, never a cancel in any language', () => {
  const t = (name: string) => ({ id: name, name, to: { statusCategory: { key: 'done' } } });
  assert.equal(pickDoneTransition([t('Cancelar solicitud'), t('Hecho')])?.name, 'Hecho');
  assert.equal(pickDoneTransition([t('Abbrechen'), t('Erledigt')])?.name, 'Erledigt');
  assert.equal(pickDoneTransition([t('Annuler'), t('Ship it')])?.name, 'Ship it');
  assert.equal(pickDoneTransition([t('Cancel request'), t('Rechazar')]), undefined);
  assert.equal(pickDoneTransition([t('Ship it'), t('Archive')]), undefined, 'two unknown ways: the issue stays where it is');
});
