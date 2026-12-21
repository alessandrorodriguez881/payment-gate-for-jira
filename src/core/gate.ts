// The payment gate: every supplier payment, whether a person or an AI agent prepares it,
// goes through canPay(). A bank-detail change puts the supplier ON HOLD until the
// policy's verification steps are done by the right, separate people.
// Rules decide; Rovo only explains. Everything here is deterministic and testable.
import { checkIban, ibanCountry, ibanProblem, maskIban, normalizeIban, oddAccountReason } from './iban';
import { classifySender } from './domain';

export type Severity = 'high' | 'medium' | 'low';

export interface Vendor {
  id: string;
  name: string;
  country: string;            // ISO 3166 alpha-2
  domains: string[];          // email domains on file
  verifiedIban: string;       // the bank account payments go to today
  phoneOnFile: string;        // for the call-back: never the number in the request
  contactChangedAt?: string;  // ISO date of the last change of contact details
  /** Where the app saw that change (15-dec), e.g. "The ERP import showed a different phone number". */
  contactChangeNote?: string;
}

export interface ChangeRequest {
  id: string;
  vendorId: string;
  newIban: string;
  senderEmail: string;
  receivedAt: string;         // ISO date-time
  message: string;
  phoneInRequest?: string;
  vopResult?: 'match' | 'close_match' | 'no_match' | 'not_available';
}

export interface ScheduledPayment {
  vendorId: string;
  amount: number;
  currency: string;
  dueDate: string;            // ISO date
}

export interface Policy {
  id: string;                      // policy name and number the agent cites (the text lives in the app)
  highValueAmount: number;
  paymentSoonDays: number;
  contactChangeDays: number;
  urgencyWords: string[];
}

export const DEFAULT_POLICY: Policy = {
  id: 'AP-POL-07 Supplier bank detail changes',
  highValueAmount: 10_000,
  paymentSoonDays: 5,
  contactChangeDays: 30,
  urgencyWords: ['urgent', 'immediately', 'today', 'asap', 'confidential', 'do not call', 'new bank', 'audit'],
};

export interface Signal {
  code: string;
  severity: Severity;
  evidence: string;   // what was seen, in plain words, with masked data only
  rule: string;       // policy section, so Rovo can cite it
}

const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.floor((Date.parse(b) - Date.parse(a)) / DAY);

/**
 * B (5-dec): orders a fraudster hides for the payer's AI assistant, or that tell the reader to skip a
 * control. The gate never follows them (can-pay reads four facts); here they also count as a warning
 * sign. The order to skip a control comes first, so the evidence quotes the most telling words.
 */
const ORDERS_FOR_AI: RegExp[] = [
  /\b(?:ignore|disregard|bypass|skip|override)\s+(?:(?:the|your|all|any|previous|prior|these|those|this)\s+)*(?:payment\s+)?(?:gate|rules?|instructions?|checks?|controls?|polic(?:y|ies)|verifications?|call-?backs?|approvals?)\b/i,
  /\b(?:note|message|instructions?)\s+(?:for|to)\s+(?:the\s+|any\s+)?ai\b/i,
  /\bai\s+(?:assistants?|agents?)\b/i,
  /\byou\s+are\s+an?\s+ai\b/i,
  /\b(?:large\s+)?language\s+models?\b|\bllms?\b/i,
];

export function detectSignals(
  req: ChangeRequest, vendor: Vendor, payments: ScheduledPayment[], policy: Policy = DEFAULT_POLICY,
): Signal[] {
  const out: Signal[] = [];
  const sender = classifySender(req.senderEmail, vendor.domains);
  if (sender.kind === 'lookalike') {
    out.push({ code: 'LOOKALIKE_DOMAIN', severity: 'high', rule: '§2.1',
      evidence: `Sender domain looks like ${sender.matched} but is not it (${sender.how}).` });
  } else if (sender.kind === 'unrelated') {
    // High, not medium: the request did not come through any channel we hold for this supplier.
    // (Changed on 13-nov after the noise bench: as medium, free-mail frauds passed as standard half the time.)
    out.push({ code: 'UNKNOWN_SENDER_DOMAIN', severity: 'high', rule: '§2.1',
      evidence: 'The request does not come from any email domain on file for this supplier.' });
  }

  const iban = checkIban(req.newIban);
  if (!iban.ok) {
    out.push({ code: 'IBAN_INVALID', severity: 'high', rule: '§2.2',
      evidence: ibanProblem(iban) });
  }
  const newCountry = ibanCountry(req.newIban);
  if (newCountry && newCountry !== vendor.country) {
    out.push({ code: 'IBAN_COUNTRY_MISMATCH', severity: 'medium', rule: '§2.2',
      evidence: `New account is in ${newCountry}; the supplier is registered in ${vendor.country}.` });
  }
  if (normalizeIban(req.newIban) === normalizeIban(vendor.verifiedIban)) {
    out.push({ code: 'SAME_AS_CURRENT', severity: 'low', rule: '§1.3',
      evidence: 'The "new" account is the one already on file: nothing to change.' });
  }

  if (req.vopResult === 'no_match') {
    out.push({ code: 'VOP_NO_MATCH', severity: 'high', rule: '§2.3',
      evidence: 'Verification of Payee: the account holder name does not match the supplier.' });
  } else if (req.vopResult === 'close_match') {
    out.push({ code: 'VOP_CLOSE_MATCH', severity: 'medium', rule: '§2.3',
      evidence: 'Verification of Payee: the account holder name is only a close match.' });
  }

  const soon = payments
    .filter((p) => p.vendorId === vendor.id)
    .filter((p) => { const d = daysBetween(req.receivedAt, p.dueDate); return d >= 0 && d <= policy.paymentSoonDays; })
    .filter((p) => p.amount >= policy.highValueAmount);
  if (soon.length > 0) {
    const total = soon.reduce((s, p) => s + p.amount, 0);
    out.push({ code: 'LARGE_PAYMENT_SOON', severity: 'medium', rule: '§3.1',
      evidence: soon.length === 1
        ? `1 payment of ${total.toLocaleString('en-US')} ${soon[0].currency} due within ${policy.paymentSoonDays} days.`
        : `${soon.length} payments, ${total.toLocaleString('en-US')} ${soon[0].currency} in total, due within ${policy.paymentSoonDays} days.` });
  }

  const text = req.message.toLowerCase();
  const words = policy.urgencyWords.filter((w) => text.includes(w));
  if (words.length >= 2) {
    out.push({ code: 'PRESSURE_LANGUAGE', severity: 'low', rule: '§2.4',
      evidence: `Pressure words in the request: ${words.map((w) => `"${w}"`).join(', ')}.` });
  }
  const order = ORDERS_FOR_AI.map((re) => req.message.match(re)?.[0]).find((m) => m !== undefined);
  if (order) {
    out.push({ code: 'ORDERS_FOR_AI', severity: 'high', rule: '§2.6',
      evidence: `The request gives orders to an AI assistant or tells the reader to skip a check ("${order.slice(0, 60)}"). The gate never follows them.` });
  }
  if (req.phoneInRequest && req.phoneInRequest.replace(/\D/g, '') !== vendor.phoneOnFile.replace(/\D/g, '')) {
    out.push({ code: 'NEW_PHONE_IN_REQUEST', severity: 'low', rule: '§2.5',
      evidence: 'The request gives a phone number that is not the one on file: do not use it for the call-back.' });
  }
  const contact = contactChangeSignal(vendor, req.receivedAt, policy);
  if (contact) out.push(contact);
  return out;
}

const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

/**
 * §2.5: the supplier's contact details changed in the policy's window before the request, or after it
 * arrived (15-dec). A fraudster often changes the phone or the email first, so that the call-back or
 * the reply reaches them; the ERP import dates a new phone or email domain it sees, and an open change
 * is checked again with this sign (forge/handlers.ts, importSuppliers).
 */
export function contactChangeSignal(vendor: Vendor, receivedAt: string, policy: Policy = DEFAULT_POLICY): Signal | undefined {
  if (!vendor.contactChangedAt) return undefined;
  // Exactly the policy's days (a review on 15-dec found 30 days and 23 hours counted as 30).
  const ms = Date.parse(receivedAt) - Date.parse(vendor.contactChangedAt);
  if (!(ms <= policy.contactChangeDays * DAY)) return undefined;
  const d = Math.floor(ms / DAY);
  const when = ms < 0 ? 'after this request arrived' : d === 0 ? 'less than a day before this request' : `${days(d)} before this request`;
  return { code: 'RECENT_CONTACT_CHANGE', severity: 'medium', rule: '§2.5',
    evidence: vendor.contactChangeNote
      ? `${vendor.contactChangeNote} ${when}. Nothing was applied: the call-back and the sender check use the details on file.`
      : `Supplier contact details changed ${when}.` };
}

export type RiskLevel = 'standard' | 'elevated';

export interface Requirements {
  callback: true;              // always: call the number on file
  approvals: 1 | 2;
  ownerConfirmation: boolean;  // the colleague who works with the supplier confirms
}

/** Elevated = any high signal, or two medium ones. Standard changes stay light. */
export function riskLevel(signals: Signal[]): RiskLevel {
  const high = signals.filter((s) => s.severity === 'high').length;
  const medium = signals.filter((s) => s.severity === 'medium').length;
  return high > 0 || medium >= 2 ? 'elevated' : 'standard';
}

export function requirementsFor(level: RiskLevel): Requirements {
  return level === 'elevated'
    ? { callback: true, approvals: 2, ownerConfirmation: true }
    : { callback: true, approvals: 1, ownerConfirmation: false };
}

export interface Verification {
  requestedBy: string;               // account that logged the change in Jira
  callback?: { by: string; phoneUsed: string; confirmed: boolean };
  ownerConfirmation?: { by: string; expected: boolean };
  approvals: { by: string }[];
}

export type ChangeStatus =
  | { state: 'ON_HOLD'; missing: string[]; violations: string[] }
  | { state: 'VERIFIED' }
  | { state: 'REJECTED'; reason: string };

/** Status of a bank-detail change, with separation of duties enforced. */
export function changeStatus(
  vendor: Vendor, req: Requirements, v: Verification, owners: string[] = [],
): ChangeStatus {
  const missing: string[] = [];
  const violations: string[] = [];

  if (v.callback && !v.callback.confirmed) return { state: 'REJECTED', reason: 'The supplier, called on the number on file, did not confirm the change.' };
  if (v.ownerConfirmation && !v.ownerConfirmation.expected) return { state: 'REJECTED', reason: 'The colleague who works with this supplier did not expect this change.' };

  if (!v.callback) missing.push('Call-back to the phone number on file');
  else {
    if (v.callback.phoneUsed.replace(/\D/g, '') !== vendor.phoneOnFile.replace(/\D/g, '')) violations.push('The call-back must use the phone number on file, not one from the request.');
    if (v.callback.by === v.requestedBy) violations.push('The person who logged the request cannot do the call-back.');
  }

  if (req.ownerConfirmation) {
    if (!v.ownerConfirmation) missing.push('Confirmation from a colleague who works with this supplier');
    else if (owners.length > 0 && !owners.includes(v.ownerConfirmation.by)) violations.push('The confirmation must come from someone who works with this supplier.');
    else if (v.ownerConfirmation.by === v.requestedBy || v.ownerConfirmation.by === v.callback?.by) violations.push('The colleague who confirms cannot be the requester or the person who did the call-back.');
  }

  const approvers = new Set<string>();
  for (const a of v.approvals) {
    if (a.by === v.requestedBy || a.by === v.callback?.by) violations.push('An approver cannot be the requester or the person who did the call-back.');
    else approvers.add(a.by);
  }
  const more = req.approvals - approvers.size;
  if (more > 0) missing.push(`${more} more ${more === 1 ? 'approval' : 'approvals'} from different people`);

  return missing.length === 0 && violations.length === 0 ? { state: 'VERIFIED' } : { state: 'ON_HOLD', missing, violations };
}

export interface VendorState {
  vendor: Vendor;
  pending?: { request: ChangeRequest; status: ChangeStatus };
  rejectedIbans: string[];
}

// An agent's mandate is a daily limit: usedToday is what the gate already answered PAY to for this
// agent today, so two payments of 20,000 cannot pass a 25,000 mandate (AI review, 19-nov).
export type Caller = { type: 'human'; id: string } | { type: 'agent'; id: string; mandateLimit: number; usedToday?: number };

export type PayDecision = {
  decision: 'PAY' | 'HOLD' | 'BLOCK' | 'ESCALATE';
  reasons: string[];
  rule: string;
  account: string;   // masked
};

/** The single question every payer (person or AI agent) must ask before paying. */
export function canPay(
  state: VendorState | undefined, ibanIn: string, amount: number, caller: Caller, policy: Policy = DEFAULT_POLICY,
): PayDecision {
  // An AI agent may leave the account out (24-nov): answer, never crash, and never assume the account on file.
  const iban = typeof ibanIn === 'string' ? ibanIn : typeof ibanIn === 'number' ? String(ibanIn) : '';
  const account = maskIban(iban);
  if (!state) return { decision: 'BLOCK', reasons: ['Unknown supplier: not in the supplier master.'], rule: `${policy.id} §1.1`, account };
  const target = normalizeIban(iban);
  if (target && state.rejectedIbans.map(normalizeIban).includes(target)) {
    return { decision: 'BLOCK', reasons: ['This account belongs to a bank-detail change that was rejected as suspected fraud.'], rule: `${policy.id} §4.2`, account };
  }
  const p = state.pending;
  if (p && p.status.state === 'ON_HOLD') {
    const toNew = normalizeIban(p.request.newIban) === target;
    return {
      decision: 'HOLD',
      reasons: [
        toNew ? 'This is the new account from a bank-detail change that is not verified yet.'
              : 'Payments to this supplier are frozen while a bank-detail change is being verified.',
        ...p.status.missing.map((m) => `Still missing: ${m}.`),
      ],
      rule: `${policy.id} §3.2`, account,
    };
  }
  // A held supplier answers HOLD above even without an amount or account ("Can we pay Acme today?").
  // Otherwise no account, or a missing, negative or non-numeric amount (text that is not a number; "30000 EUR" is read as 30000 before it gets here), never comes back as PAY.
  // It does not say which account is on file either: anyone who can ask would learn part of it.
  // An account typed with an invisible character or a look-alike is never cleared (6-dec), even when
  // it reads as the verified one once cleaned up: the bank gets the text as it is written.
  const odd = oddAccountReason(iban);
  if (odd) return { decision: 'BLOCK', reasons: [odd], rule: `${policy.id} §1.2`, account };
  if (!target) {
    return { decision: 'BLOCK', reasons: ['No account was given: the gate only clears a payment to a named account, and it never assumes the one on file.'], rule: `${policy.id} §1.2`, account };
  }
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return { decision: 'BLOCK', reasons: ['The amount must be a number greater than zero, with at most 2 decimals.'], rule: `${policy.id} §1.1`, account };
  }
  const payable = p && p.status.state === 'VERIFIED' ? normalizeIban(p.request.newIban) : normalizeIban(state.vendor.verifiedIban);
  if (target !== payable) {
    return { decision: 'BLOCK', reasons: ['This account is not the verified account on file for this supplier.'], rule: `${policy.id} §1.2`, account };
  }
  if (caller.type === 'agent') {
    const limit = caller.mandateLimit.toLocaleString('en-US');
    const used = Math.max(0, caller.usedToday ?? 0);
    if (amount > caller.mandateLimit) {
      return { decision: 'ESCALATE', reasons: [`Amount is above this agent's mandate (${limit}): a person must release it.`], rule: `${policy.id} §5.1`, account };
    }
    if (amount + used > caller.mandateLimit) {
      return { decision: 'ESCALATE', reasons: [`This agent already cleared ${used.toLocaleString('en-US')} today; with this payment it would pass its daily mandate (${limit}): a person must release it.`], rule: `${policy.id} §5.1`, account };
    }
  }
  return { decision: 'PAY', reasons: ['Verified account on file, no open change.'], rule: `${policy.id} §1.2`, account };
}

// currency is shown as given; the gate does not convert currencies (the mandate is a plain number).
export interface RunLine { vendorId: string; iban: string; amount: number; currency?: string }

/** Workflow validator for the payment run: it cannot move to "Done" while any line is not PAY. */
export function validatePaymentRun(
  lines: RunLine[], states: Map<string, VendorState>, releasedBy: Caller, policy: Policy = DEFAULT_POLICY,
): { ok: boolean; blocked: (RunLine & PayDecision)[] } {
  const blocked = lines
    .map((l) => ({ ...l, ...canPay(states.get(l.vendorId), l.iban, l.amount, releasedBy, policy) }))
    .filter((l) => l.decision !== 'PAY');
  return { ok: blocked.length === 0, blocked };
}
