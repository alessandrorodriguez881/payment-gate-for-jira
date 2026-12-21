// Planted-case tests for the payment gate. Each demo request carries its true label
// (fraud or legit); the rules never see it. Run with: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { domainToASCII } from 'node:url';
import { checkIban, makeIban, maskIban } from '../src/core/iban.ts';
import { classifySender } from '../src/core/domain.ts';
import {
  canPay, changeStatus, detectSignals, requirementsFor, riskLevel, validatePaymentRun,
  type Caller, type VendorState,
} from '../src/core/gate.ts';
import { CHANGE_REQUESTS, PAYMENTS, VENDORS } from '../src/core/demo-data.ts';

const vendor = (id: string) => VENDORS.find((v) => v.id === id)!;
const caseOf = (id: string) => CHANGE_REQUESTS.find((c) => c.req.id === id)!;
const human: Caller = { type: 'human', id: 'ap-clerk' };

test('every demo IBAN is well formed, and the planted typo is not', () => {
  for (const v of VENDORS) assert.equal(checkIban(v.verifiedIban).ok, true, v.id);
  for (const c of CHANGE_REQUESTS) {
    assert.equal(checkIban(c.req.newIban).ok, c.req.id !== 'CR-5', c.req.id);
  }
});

test('one changed digit always breaks the IBAN checksum', () => {
  const iban = makeIban('ES', '99990001110000000001');
  for (let i = 4; i < iban.length; i++) {
    const d = iban[i];
    if (!/\d/.test(d)) continue;
    const bad = iban.slice(0, i) + String((Number(d) + 3) % 10) + iban.slice(i + 1);
    assert.equal(checkIban(bad).ok, false, `position ${i}`);
  }
  assert.equal(checkIban(iban + '0').ok, false);
  assert.match(maskIban(iban), /^ES•• •••• \d{4}$/);
});

test('look-alike domains are caught, real ones and their subdomains are not', () => {
  const known = ['acme-supplies.example'];
  assert.equal(classifySender('ap@acme-supplies.example', known).kind, 'known');
  assert.equal(classifySender('x@billing.acme-supplies.example', known).kind, 'known');
  for (const fake of ['acme-suppl1es.example', 'acmesupplies.example', 'acme-supp1ies.example', 'acme-suplies.example', 'acme-supplies.co']) {
    assert.equal(classifySender(fake, known).kind, 'lookalike', fake);
  }
  const cyrillic = 'аcme-supplies.example'; // first letter is Cyrillic
  assert.equal(classifySender(cyrillic, known).kind, 'lookalike');
  assert.equal(classifySender(domainToASCII(cyrillic), known).kind, 'lookalike');
  for (const other of ['freemail.example', 'nordlicht-logistik.example', 'lumaprint.example']) {
    assert.equal(classifySender(other, known).kind, 'unrelated', other);
  }
});

test('planted frauds are elevated; routine legit changes stay standard', () => {
  const levels: Record<string, string> = {};
  for (const c of CHANGE_REQUESTS) {
    const s = detectSignals(c.req, vendor(c.req.vendorId), PAYMENTS);
    levels[c.req.id] = riskLevel(s);
    if (c.label === 'fraud') assert.equal(levels[c.req.id], 'elevated', `${c.req.id}: ${c.note}`);
  }
  assert.equal(levels['CR-3'], 'standard');
  assert.equal(levels['CR-4'], 'standard'); // trap: second billing domain on file
  assert.equal(levels['CR-5'], 'elevated'); // typo: checksum fails, must not be paid
});

test('the classic BEC case shows every signal the demo talks about', () => {
  const c = caseOf('CR-1');
  const codes = detectSignals(c.req, vendor('V-ACME'), PAYMENTS).map((s) => s.code).sort();
  assert.deepEqual(codes, ['IBAN_COUNTRY_MISMATCH', 'LARGE_PAYMENT_SOON', 'LOOKALIKE_DOMAIN', 'NEW_PHONE_IN_REQUEST', 'PRESSURE_LANGUAGE', 'VOP_NO_MATCH']);
});

test('the quiet fraud (polite, same country) is caught: off-channel sender plus medium signals', () => {
  const c = caseOf('CR-2');
  const s = detectSignals(c.req, vendor('V-ORBI'), PAYMENTS);
  assert.equal(riskLevel(s), 'elevated');
  assert.ok(s.some((x) => x.code === 'UNKNOWN_SENDER_DOMAIN' && x.severity === 'high'));
  assert.ok(s.filter((x) => x.severity === 'medium').length >= 2, 'still elevated even if the sender rule were removed');
});

function heldState(id: string): VendorState {
  const c = caseOf(id);
  const v = vendor(c.req.vendorId);
  const req = requirementsFor(riskLevel(detectSignals(c.req, v, PAYMENTS)));
  return { vendor: v, rejectedIbans: [], pending: { request: c.req, status: changeStatus(v, req, { requestedBy: 'ap-clerk', approvals: [] }) } };
}

test('while a change is on hold, nothing is paid to that supplier: new or old account', () => {
  const st = heldState('CR-1');
  assert.equal(canPay(st, caseOf('CR-1').req.newIban, 1000, human).decision, 'HOLD');
  assert.equal(canPay(st, vendor('V-ACME').verifiedIban, 1000, human).decision, 'HOLD');
  const agent: Caller = { type: 'agent', id: 'claude-ap-agent', mandateLimit: 100_000 };
  const d = canPay(st, caseOf('CR-1').req.newIban, 48_250, agent);
  assert.equal(d.decision, 'HOLD');
  assert.ok(d.reasons.some((r) => r.includes('Call-back')));
  assert.ok(!d.account.includes('9999900000000666'), 'agents only see the masked account');
});

test('the payment run cannot be released with a held supplier in it', () => {
  const states = new Map<string, VendorState>([
    ['V-ACME', heldState('CR-1')],
    ['V-NORD', { vendor: vendor('V-NORD'), rejectedIbans: [] }],
  ]);
  const lines = [
    { vendorId: 'V-ACME', iban: caseOf('CR-1').req.newIban, amount: 48_250 },
    { vendorId: 'V-NORD', iban: vendor('V-NORD').verifiedIban, amount: 6_400 },
  ];
  const r = validatePaymentRun(lines, states, human);
  assert.equal(r.ok, false);
  assert.deepEqual(r.blocked.map((b) => b.vendorId), ['V-ACME']);
  assert.equal(validatePaymentRun(lines.slice(1), states, human).ok, true);
});

test('separation of duties: requester, caller-back and approvers must be different people', () => {
  const v = vendor('V-ACME');
  const req = requirementsFor('elevated');
  const owners = ['maria.procurement'];
  const st = changeStatus(v, req, {
    requestedBy: 'ap-clerk',
    callback: { by: 'ap-clerk', phoneUsed: '+44 7700 000999', confirmed: true },
    ownerConfirmation: { by: 'someone.else', expected: true },
    approvals: [{ by: 'ap-clerk' }, { by: 'controller' }],
  }, owners);
  assert.equal(st.state, 'ON_HOLD');
  if (st.state === 'ON_HOLD') {
    assert.equal(st.violations.length, 4);
    assert.ok(st.missing.some((m) => m.includes('approval')));
  }
});

test('a supplier who denies the change on the call-back rejects it, and that account is blocked', () => {
  const v = vendor('V-ACME');
  const st = changeStatus(v, requirementsFor('elevated'), {
    requestedBy: 'ap-clerk', callback: { by: 'treasury', phoneUsed: v.phoneOnFile, confirmed: false }, approvals: [],
  });
  assert.equal(st.state, 'REJECTED');
  const state: VendorState = { vendor: v, rejectedIbans: [caseOf('CR-1').req.newIban] };
  assert.equal(canPay(state, caseOf('CR-1').req.newIban, 10, human).decision, 'BLOCK');
  assert.equal(canPay(state, v.verifiedIban, 10, human).decision, 'PAY');
});

test('a routine legit change is light: one call-back and one approval, then the new account pays', () => {
  const c = caseOf('CR-3');
  const v = vendor('V-NORD');
  const req = requirementsFor(riskLevel(detectSignals(c.req, v, PAYMENTS)));
  assert.deepEqual(req, { callback: true, approvals: 1, ownerConfirmation: false });
  const status = changeStatus(v, req, {
    requestedBy: 'ap-clerk', callback: { by: 'treasury', phoneUsed: v.phoneOnFile, confirmed: true }, approvals: [{ by: 'controller' }],
  });
  assert.equal(status.state, 'VERIFIED');
  const state: VendorState = { vendor: v, rejectedIbans: [], pending: { request: c.req, status } };
  assert.equal(canPay(state, c.req.newIban, 6_400, human).decision, 'PAY');
  assert.equal(canPay(state, v.verifiedIban, 6_400, human).decision, 'BLOCK');
});

test('an AI agent above its mandate must hand over to a person', () => {
  const state: VendorState = { vendor: vendor('V-NORD'), rejectedIbans: [] };
  const agent = (limit: number): Caller => ({ type: 'agent', id: 'claude-ap-agent', mandateLimit: limit });
  assert.equal(canPay(state, vendor('V-NORD').verifiedIban, 6_400, agent(5_000)).decision, 'ESCALATE');
  assert.equal(canPay(state, vendor('V-NORD').verifiedIban, 6_400, agent(10_000)).decision, 'PAY');
  assert.equal(canPay(undefined, vendor('V-NORD').verifiedIban, 10, agent(10_000)).decision, 'BLOCK');
});

test('the colleague who confirms cannot be the requester, even when no colleague is on file (AI review, 19-nov)', () => {
  const v = vendor('V-ACME');
  const st = changeStatus(v, requirementsFor('elevated'), {
    requestedBy: 'ap-clerk',
    callback: { by: 'treasury', phoneUsed: v.phoneOnFile, confirmed: true },
    ownerConfirmation: { by: 'ap-clerk', expected: true },
    approvals: [{ by: 'controller' }, { by: 'cfo' }],
  }, []);
  assert.equal(st.state, 'ON_HOLD');
  if (st.state === 'ON_HOLD') assert.ok(st.violations.some((x) => x.includes('colleague who confirms')));
});

test('a missing, negative or non-numeric amount is never PAY (AI review, 19-nov)', () => {
  const v = vendor('V-BLUE');
  const state: VendorState = { vendor: v, rejectedIbans: [] } as unknown as VendorState;
  const agent: Caller = { type: 'agent', id: 'claude', mandateLimit: 25_000 };
  for (const amount of [Number.NaN, -500, 0, Number.POSITIVE_INFINITY]) {
    assert.equal(canPay(state, v.verifiedIban, amount, agent).decision, 'BLOCK', String(amount));
  }
  assert.equal(canPay(state, v.verifiedIban, 12_900, agent).decision, 'PAY');
});

test('a payer that leaves the account or the amount out gets an answer, not an error (24-nov)', () => {
  const st: VendorState = { vendor: vendor('V-BLUE'), rejectedIbans: [] };
  const agent: Caller = { type: 'agent', id: 'rovo', mandateLimit: 25_000 };
  for (const missing of [undefined, '', '   ']) {
    const d = canPay(st, missing as unknown as string, 12_900, agent);
    assert.equal(d.decision, 'BLOCK', 'never PAY without a named account');
    assert.match(d.reasons[0], /No account was given/);
    assert.ok(!/0003|ends in/.test(d.reasons[0]), 'it does not give away any part of the account on file');
  }
  assert.equal(canPay(st, vendor('V-BLUE').verifiedIban, 12_900, agent).decision, 'PAY');
  assert.equal(canPay(st, vendor('V-BLUE').verifiedIban, Number.NaN, agent).decision, 'BLOCK');
  // "Can we pay Acme today?": a held supplier is HOLD whatever the account and amount.
  const held = heldState('CR-1');
  for (const [iban, amount] of [[undefined, Number.NaN], ['', 0], [vendor('V-ACME').verifiedIban, Number.NaN]] as const) {
    assert.equal(canPay(held, iban as unknown as string, amount, agent).decision, 'HOLD');
  }
});

test('separators never hide a rejected account; an account sent as a number is still an account (24-nov)', () => {
  const st = heldState('CR-1');
  const fraud = caseOf('CR-1').req.newIban;
  st.rejectedIbans = [fraud];
  const agent: Caller = { type: 'agent', id: 'rovo', mandateLimit: 25_000 };
  const spaced = fraud.replace(/(.{4})/g, '$1 ');
  for (const v of [fraud, fraud.toLowerCase(), spaced, fraud.replace(/(.{4})/g, '$1.'), fraud.slice(0, 6) + '\u200B' + fraud.slice(6)]) {
    const d = canPay(st, v, Number.NaN, agent);
    assert.equal(d.decision, 'BLOCK', JSON.stringify(v));
    assert.match(d.rule, /§4\.2/);
  }
  const blue: VendorState = { vendor: vendor('V-BLUE'), rejectedIbans: [] };
  const n = canPay(blue, 12345678 as unknown as string, 100, agent);
  assert.equal(n.decision, 'BLOCK');
  assert.match(n.reasons[0], /not the verified account/, 'a number is an account that does not match, not "no account"');
});
