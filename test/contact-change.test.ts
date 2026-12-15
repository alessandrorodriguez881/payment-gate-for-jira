// The fraudster first changes the supplier's phone or email in the ERP, then asks for the bank change
// (threat model, 15-dec). The import never applies a new phone or email domain, but it dates it: for 30
// days a bank-detail change gets the recent-contact-change sign (§2.5), and an open one is checked
// again with it. Steps can be added that way, never removed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeIban } from '../src/core/iban.ts';
import { planImport } from '../src/core/supplier-import.ts';
import { detectSignals, type ChangeRequest } from '../src/core/gate.ts';
import { CHANGE_REQUESTS, PAYMENTS, VENDORS } from '../src/core/demo-data.ts';
import { MemoryStore } from '../src/forge/store.ts';
import { importSuppliers, onChangeRequest, recordStep, setupDemo } from '../src/forge/handlers.ts';
import { importSuppliersFor } from '../src/forge/site.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import { STATUS_PROP, type Note } from '../src/forge/issue-notes.ts';

const NOW = '2026-12-07T09:00:00Z';
const at = (days: number) => new Date(Date.parse(NOW) + days * 86_400_000).toISOString();
const nord = VENDORS.find((v) => v.id === 'V-NORD')!;
const FRAUD_PHONE = '+49 30 0000 999';

/** V-NORD's row in an ERP export: the details on file, with a phone or an email changed. */
const row = (change: { phone?: string; email?: string } = {}) =>
  `id,name,country,email,iban,phone\nV-NORD,${nord.name},DE,${change.email ?? 'ap@' + nord.domains[0]},${nord.verifiedIban},${change.phone ?? nord.phoneOnFile}`;

/** A routine change from the supplier's own domain: on its own, no warning sign (or only the one its account brings). */
const routine = (receivedAt: string, newIban = makeIban('DE', '999900021000000021')): ChangeRequest => ({
  id: 'CR-T', vendorId: 'V-NORD', newIban, senderEmail: 'buchhaltung@nordlicht-logistik.example', receivedAt,
  message: 'We are moving our account to a new bank from January.', vopResult: 'match',
});
const hasSign = (req: ChangeRequest, v = nord) => detectSignals(req, v, PAYMENTS).some((s) => s.code === 'RECENT_CONTACT_CHANGE');

class FakeJira implements JiraPort {
  issues = new Map<string, { props: Record<string, unknown>; comments: Note[] }>();
  async findProject(): Promise<ProjectRef> { return { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' }; }
  async createIssue(): Promise<string> { throw new Error('not used'); }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) { this.issues.get(k)!.props[prop] = structuredClone(value); }
  async isAdmin() { return true; }
  async addComment(k: string, note: Note) { this.issues.get(k)!.comments.push(structuredClone(note)); }
}
const text = (note: Note) => note.map((p) => p.map((x) => (typeof x === 'string' ? x : `@${x.mention}`)).join('')).join('\n');

test('a new phone in the ERP file is not applied, but a bank-detail change in the next 30 days gets the recent-contact-change sign', async () => {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  assert.equal(hasSign(routine(at(3))), false, 'without the import, the routine change has no such sign');
  const r = await importSuppliers(store, row({ phone: FRAUD_PHONE }), 'importer', NOW);
  assert.deepEqual(r.needsVerifiedChange, [{ id: 'V-NORD', fields: ['phone on file'] }]);
  assert.deepEqual(r.contactChanges, [{ id: 'V-NORD', fields: ['phone on file'] }]);
  const rec = (await store.getVendor('V-NORD'))!;
  assert.equal(rec.vendor.phoneOnFile, nord.phoneOnFile, 'the call-back number is unchanged');

  const h = await onChangeRequest(store, 'PAY-1', routine(at(3)), 'clerk', at(3));
  assert.ok(h.ok);
  const sign = h.signals.find((s) => s.code === 'RECENT_CONTACT_CHANGE');
  assert.equal(sign?.severity, 'medium');
  assert.equal(sign?.rule, '§2.5');
  assert.equal(sign?.evidence, 'The ERP import showed a different phone number 3 days before this request. Nothing was applied: the call-back and the sender check use the details on file.');
  assert.equal(hasSign(routine(at(30)), rec.vendor), true, 'day 30 is still in the window');
  assert.equal(hasSign(routine(at(31)), rec.vendor), false, 'after 30 days the sign is gone');
});

test('a new email domain in the ERP file counts the same way, and the demo\'s own date keeps its wording', async () => {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  const r = await importSuppliers(store, row({ email: 'ap@nordlicht-billing.example' }), 'importer', NOW);
  assert.deepEqual(r.contactChanges.map((c) => c.fields), [['email domains']]);
  const rec = (await store.getVendor('V-NORD'))!;
  assert.deepEqual(rec.vendor.domains, nord.domains, 'the domains on file are unchanged');
  const sign = detectSignals(routine(at(1)), rec.vendor, PAYMENTS).find((s) => s.code === 'RECENT_CONTACT_CHANGE');
  assert.match(sign!.evidence, /^The ERP import showed a new email domain 1 day before this request\./);
  // The demo supplier with a contact change already on file (CR-2, Orbis) reads as before.
  const cr2 = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-2')!.req;
  const orbi = VENDORS.find((v) => v.id === 'V-ORBI')!;
  assert.equal(detectSignals(cr2, orbi, PAYMENTS).find((s) => s.code === 'RECENT_CONTACT_CHANGE')?.evidence, 'Supplier contact details changed 11 days before this request.');
});

test('importing the same file again does not restart the 30 days; a different new phone does, and so does the old one after the file agreed again', async () => {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  const dated = async () => (await store.getVendor('V-NORD'))!.vendor.contactChangedAt;
  await importSuppliers(store, row({ phone: FRAUD_PHONE }), 'importer', NOW);
  const again = await importSuppliers(store, row({ phone: FRAUD_PHONE }), 'importer', at(10));
  assert.deepEqual(again.contactChanges, []);
  assert.equal(await dated(), NOW, 'the same difference is not dated again');
  const other = await importSuppliers(store, row({ phone: '+49 30 0000 888' }), 'importer', at(12));
  assert.deepEqual(other.contactChanges.map((c) => c.id), ['V-NORD']);
  assert.equal(await dated(), at(12));
  const agrees = await importSuppliers(store, row(), 'importer', at(50));
  assert.deepEqual(agrees.contactChanges, []);
  assert.equal(agrees.unchanged, 1);
  assert.equal((await store.getVendor('V-NORD'))!.erpContact, undefined, 'the file agrees with the details on file again');
  const back = await importSuppliers(store, row({ phone: FRAUD_PHONE }), 'importer', at(60));
  assert.deepEqual(back.contactChanges.map((c) => c.id), ['V-NORD'], 'the earlier number coming back is a new change');
  assert.equal(await dated(), at(60));

  // What an earlier import showed is not dated again when a file leaves part of it out or has empty cells (review, 15-dec).
  const s2 = new MemoryStore();
  await setupDemo(s2, NOW);
  const both = `id,name,country,email,iban,phone\nV-NORD,${nord.name},DE,ap@${nord.domains[0]} ap@nordlicht-billing.example,${nord.verifiedIban},${FRAUD_PHONE}`;
  assert.deepEqual((await importSuppliers(s2, both, 'importer', NOW)).contactChanges.map((c) => c.fields), [['phone on file', 'email domains']]);
  assert.deepEqual((await importSuppliers(s2, row({ phone: FRAUD_PHONE }), 'importer', at(20))).contactChanges, [], 'the same phone, without the new domain');
  const empty = `id,name,country,email,iban,phone\nV-NORD,${nord.name},DE,,${nord.verifiedIban},`;
  assert.deepEqual((await importSuppliers(s2, empty, 'importer', at(21))).contactChanges, []);
  assert.deepEqual((await importSuppliers(s2, row({ phone: FRAUD_PHONE }), 'importer', at(25))).contactChanges, [], 'empty cells forget nothing');
  assert.equal((await s2.getVendor('V-NORD'))!.vendor.contactChangedAt, NOW);
});

test('the sign counts exactly 30 days, and a change less than a day old says so', () => {
  const v = { ...nord, contactChangedAt: '2026-12-07T22:00:00Z', contactChangeNote: 'The ERP import showed a different phone number' };
  const sign = (receivedAt: string) => detectSignals(routine(receivedAt), v, PAYMENTS).find((s) => s.code === 'RECENT_CONTACT_CHANGE')?.evidence;
  assert.match(sign('2026-12-08T21:00:00Z')!, /less than a day before this request/);
  assert.match(sign('2026-12-09T21:59:00Z')!, / 1 day before this request/);
  assert.match(sign('2027-01-06T22:00:00Z')!, / 30 days before this request/);
  assert.equal(sign('2027-01-06T23:00:00Z'), undefined, '30 days and one hour is outside the window');
  assert.match(sign('2026-12-07T21:00:00Z')!, /after this request arrived/);
});

test('an empty cell, the same number written with 00 instead of +, or a domain on file that the file leaves out, is no new contact detail', () => {
  const empty = planImport(`id,name,country,email,iban,phone\nV-NORD,${nord.name},DE,,${nord.verifiedIban},`, VENDORS);
  assert.deepEqual(empty.needsVerifiedChange, []);
  assert.deepEqual(empty.contactSeen, []);
  assert.equal(empty.unchanged, 1);
  const blue = VENDORS.find((v) => v.id === 'V-BLUE')!;   // two email domains on file
  const plan = planImport([
    'id,name,country,email,iban,phone',
    `V-NORD,${nord.name},DE,ap@${nord.domains[0]},${nord.verifiedIban},0049 30 0000 202`,
    `V-BLUE,${blue.name},IE,ar@bluewave.example,${blue.verifiedIban},${blue.phoneOnFile}`,
  ].join('\n'), VENDORS);
  assert.equal(nord.phoneOnFile, '+49 30 0000 202');
  assert.deepEqual(plan.contactSeen, []);
  assert.deepEqual(plan.needsVerifiedChange, [{ id: 'V-BLUE', fields: ['email domains'] }], 'a missing domain is still reported, and never applied');
  for (const phone of ['+49 (0)30 0000 202', '0']) {
    const p = planImport(`id,name,country,email,iban,phone\nV-NORD,${nord.name},DE,ap@${nord.domains[0]},${nord.verifiedIban},${phone}`, VENDORS);
    assert.deepEqual([p.needsVerifiedChange, p.contactSeen], [[], []], phone);
  }
});

test('an open bank-detail change is checked again: the new sign makes it elevated, its issue gets a comment, and the steps already recorded still count', async () => {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  const jira = new FakeJira();
  jira.issues.set('PAY-7', { props: {}, comments: [] });
  // An account in another country (one medium sign): standard, one approval.
  const h = await onChangeRequest(store, 'PAY-7', routine(NOW, makeIban('AT', '9999900000000021')), 'clerk', NOW);
  assert.ok(h.ok);
  assert.equal(h.risk, 'standard');
  assert.deepEqual(h.signals.map((s) => s.code), ['IBAN_COUNTRY_MISMATCH']);
  await recordStep(store, 'V-NORD', { kind: 'callback', phoneUsed: nord.phoneOnFile, confirmed: true }, 'caller', at(1));

  const r = await importSuppliersFor(store, jira, row({ phone: FRAUD_PHONE }), 'importer', at(2));
  assert.deepEqual(r.reassessed.map((x) => [x.issueKey, x.risk]), [['PAY-7', 'elevated']]);
  const p = (await store.getVendor('V-NORD'))!.pending!;
  assert.deepEqual(p.requirements, { callback: true, approvals: 2, ownerConfirmation: true });
  assert.deepEqual(p.signals.map((s) => s.code), ['IBAN_COUNTRY_MISMATCH', 'RECENT_CONTACT_CHANGE']);
  assert.match(p.signals[1].evidence, /^The ERP import showed a different phone number after this request arrived\./);
  assert.equal(p.verification.callback?.confirmed, true, 'the call-back already recorded still counts');
  assert.deepEqual(p.status, { state: 'ON_HOLD', violations: [],
    missing: ['Confirmation from a colleague who works with this supplier', '2 more approval(s) from different people'] });

  const issue = jira.issues.get('PAY-7')!;
  assert.deepEqual(issue.props[STATUS_PROP], { state: 'ON_HOLD', supplier: nord.name, risk: 'elevated' });
  const said = text(issue.comments.at(-1)!);
  assert.match(said, /^Payment Gate: new warning sign for Nordlicht Logistik GmbH \(demo\): The ERP import showed a different phone number after this request arrived\./);
  assert.match(said, /This change is now elevated risk and stays ON HOLD\. To verify: Confirmation from a colleague/);

  // One approval was enough before the import; now it is not.
  await recordStep(store, 'V-NORD', { kind: 'approve' }, 'approver-1', at(3));
  assert.equal((await store.getVendor('V-NORD'))!.pending?.status.state, 'ON_HOLD');
  assert.equal(r.reassessed[0].commented, true);
  // Another new phone later: the change already has the sign, so its evidence and its steps stay as they are.
  await importSuppliersFor(store, jira, row({ phone: '+49 30 0000 777' }), 'importer', at(4));
  assert.deepEqual((await store.getVendor('V-NORD'))!.pending!.signals, p.signals);
  assert.equal(jira.issues.get('PAY-7')!.comments.length, 1);
});

test('a change is never stuck: when the only colleague on the supplier\'s list did the call-back, the second approval stands for the confirmation', async () => {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  const jira = new FakeJira();
  jira.issues.set('PAY-8', { props: {}, comments: [] });
  await onChangeRequest(store, 'PAY-8', routine(NOW, makeIban('AT', '9999900000000021')), 'clerk', NOW);
  await recordStep(store, 'V-NORD', { kind: 'callback', phoneUsed: nord.phoneOnFile, confirmed: true }, 'owner-v-nord', at(1));
  const r = await importSuppliersFor(store, jira, row({ phone: FRAUD_PHONE }), 'importer', at(2));
  assert.equal(r.reassessed[0].risk, 'elevated');
  const rec = (await store.getVendor('V-NORD'))!;
  assert.deepEqual(rec.owners, ['owner-v-nord']);
  assert.deepEqual(rec.pending!.requirements, { callback: true, approvals: 2, ownerConfirmation: false });
  assert.match(rec.history.at(-1)!.event, /the second approval stands for that/);
  await recordStep(store, 'V-NORD', { kind: 'approve' }, 'approver-1', at(3));
  const done = await recordStep(store, 'V-NORD', { kind: 'approve' }, 'approver-2', at(3));
  assert.ok(done.ok);
  assert.equal(done.ok && done.status.state, 'VERIFIED');
});
