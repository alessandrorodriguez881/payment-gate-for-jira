// An account another supplier already has (10-dec, §2.7). A fraudster who reuses one account behind two
// impersonated suppliers, or a fraud account rejected for one supplier that comes back under another name,
// is a high warning sign; another supplier's verified account (a factoring company, a group treasury) is
// a medium one. The other supplier is named, never the account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import { canPayTool, onChangeRequest, recordStep, setupDemo } from '../src/forge/handlers.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';
import { makeIban, normalizeIban } from '../src/core/iban.ts';
import { policySections } from '../src/core/policy-text.ts';

const NOW = '2026-12-10T09:00:00Z';
const cr = (id: string) => CHANGE_REQUESTS.find((c) => c.req.id === id)!.req;
const acme = VENDORS.find((v) => v.id === 'V-ACME')!;
// A German account the fraudster controls. Nordlicht is German, so for Nordlicht nothing but §2.7 stands out.
const MULE = makeIban('DE', '999900029900000099');
// Nordlicht's routine, legitimate change (CR-3: its own domain, same country, a VoP match), to another account.
const routine = (newIban: string, id = 'CR-9') => ({ ...cr('CR-3'), id, newIban });
const sign = (r: Awaited<ReturnType<typeof onChangeRequest>>) => (r.ok ? r.signals.find((s) => s.code === 'ACCOUNT_OF_ANOTHER_SUPPLIER') : undefined);

async function demo() {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  return s;
}

test('the routine change alone stays standard: the new sign is what makes the difference below', async () => {
  const r = await onChangeRequest(await demo(), 'AP-103', routine(makeIban('DE', '999900021000000021')), 'ap-clerk', NOW);
  assert.ok(r.ok);
  assert.equal(r.risk, 'standard');
  assert.equal(sign(r), undefined);
});

test('a fraud account rejected for one supplier comes back under another name: high, and the first supplier is named', async () => {
  const s = await demo();
  assert.ok((await onChangeRequest(s, 'AP-101', { ...cr('CR-1'), id: 'CR-8', newIban: MULE }, 'ap-clerk', NOW)).ok);
  const no = await recordStep(s, 'V-ACME', { kind: 'callback', phoneUsed: acme.phoneOnFile, confirmed: false }, 'treasury', NOW);
  assert.ok(no.ok);
  assert.equal((await s.getVendor('V-ACME'))?.pending, undefined, 'Acme said no on the call-back: the change is rejected');

  const r = await onChangeRequest(s, 'AP-109', routine(MULE), 'ap-clerk', NOW);
  assert.ok(r.ok);
  const x = sign(r);
  assert.equal(x?.severity, 'high');
  assert.equal(x?.rule, '§2.7');
  assert.match(x!.evidence, /rejected as suspected fraud for Acme Supplies S\.L\. \(demo\)/);
  assert.ok(!x!.evidence.includes(normalizeIban(MULE)), 'the account itself is never shown');
  assert.equal(r.risk, 'elevated', 'a routine-looking request now needs the full verification');
  const pay = await canPayTool(s, { vendorId: 'V-NORD', iban: MULE, amount: 6_400 }, 'claude-ap-agent', NOW);
  assert.equal(pay.decision, 'HOLD');
});

test('one account asked for two suppliers at once: the second request names the first one and its issue', async () => {
  const s = await demo();
  assert.ok((await onChangeRequest(s, 'AP-101', { ...cr('CR-1'), id: 'CR-8', newIban: MULE }, 'ap-clerk', NOW)).ok);
  const r = await onChangeRequest(s, 'AP-109', routine(MULE), 'ap-clerk', NOW);
  assert.ok(r.ok);
  assert.equal(sign(r)?.severity, 'high');
  assert.match(sign(r)!.evidence, /requested for Acme Supplies S\.L\. \(demo\) \(AP-101\), and that change is not verified/);
  assert.equal(r.risk, 'elevated');
});

test("another supplier's verified account is a medium sign: it asks why, without the full elevated route on its own", async () => {
  const s = await demo();
  const group = makeIban('DE', '999900027700000077');
  await s.putVendor({
    vendor: { id: 'V-RHEIN', name: 'Rhein Group Treasury (test)', country: 'DE', domains: ['rhein-group.example'], verifiedIban: group, phoneOnFile: '+49 30 0000 777' },
    owners: [], rejectedIbans: [], history: [],
  });
  const r = await onChangeRequest(s, 'AP-109', routine(group), 'ap-clerk', NOW);
  assert.ok(r.ok);
  assert.equal(sign(r)?.severity, 'medium');
  assert.match(sign(r)!.evidence, /already the verified account of Rhein Group Treasury \(test\)\. A factoring company or a group treasury can explain it/);
  assert.equal(r.risk, 'standard', 'one medium sign alone does not make it elevated');
});

test("a supplier's own rejected account is still REJECTED_BEFORE, not counted twice; a fresh account gets no §2.7 sign", async () => {
  const s = await demo();
  assert.ok((await onChangeRequest(s, 'AP-101', { ...cr('CR-1'), id: 'CR-8', newIban: MULE }, 'ap-clerk', NOW)).ok);
  assert.ok((await recordStep(s, 'V-ACME', { kind: 'callback', phoneUsed: acme.phoneOnFile, confirmed: false }, 'treasury', NOW)).ok);
  const again = await onChangeRequest(s, 'AP-102', { ...cr('CR-1'), id: 'CR-10', newIban: MULE }, 'ap-clerk', NOW);
  assert.ok(again.ok);
  assert.ok(again.signals.some((x) => x.code === 'REJECTED_BEFORE'));
  assert.equal(sign(again), undefined);
  const fresh = await onChangeRequest(await demo(), 'AP-103', routine(makeIban('DE', '999900021000000021')), 'ap-clerk', NOW);
  assert.equal(sign(fresh), undefined);
});

test('the policy page has the rule: §2.7, high and medium', () => {
  const s = policySections().flatMap((c) => c.sections).find((x) => x.id === '2.7');
  assert.ok(s);
  assert.match(s.text.join(' '), /High: the new account was rejected as suspected fraud for another supplier/);
  assert.match(s.text.join(' '), /Medium: the new account is already the verified account of another supplier/);
});
