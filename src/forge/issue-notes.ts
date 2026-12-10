// What the gate writes on the Jira issue of a bank-detail change (8-dec; mid-term jury: "the hold should
// show in Jira itself"): a comment when the supplier goes on hold, one per verification step, and the
// outcome. Plain data, so the tests read it without Forge: each paragraph is a list of pieces, text or
// a person (an Atlassian account becomes a mention; a demo persona is written by name).
import { DEFAULT_POLICY, type ChangeStatus, type RiskLevel, type Signal } from '../core/gate';
import { who } from './panel-model';

export type Piece = string | { mention: string };
export type Note = Piece[][];

/**
 * A copy of the request's state on the issue, for Jira search (JQL: paymentGateState = ON_HOLD).
 * Anyone who can edit the issue could change it, so the gate never reads it: its own storage decides.
 */
export const STATUS_PROP = 'payment-gate-status';
export type IssueState = 'ON_HOLD' | 'VERIFIED' | 'REJECTED' | 'NOT_APPLIED';
export type IssueStatus = { state: IssueState; supplier: string; risk?: RiskLevel };

const HEAD = 'Payment Gate: ';
const POLICY = DEFAULT_POLICY.id.split(' ')[0];   // "AP-POL-07": the policy page in Confluence has the full name
const person = (id: string): Piece => {
  const w = who(id);
  return w.accountId ? { mention: w.accountId } : (w.name ?? id);
};

/** The first comment: the supplier is on hold, why, and what is still needed. */
export function holdNote(
  supplier: string, newAccount: string, r: { risk: RiskLevel; signals: Signal[]; status: ChangeStatus }, by: string,
): Note {
  const note: Note = [[
    `${HEAD}${supplier} is ON HOLD (${r.risk} risk). Every payment to this supplier gets HOLD until this change to ${newAccount} is verified or rejected. Logged by `,
    person(by), '.',
  ]];
  if (r.signals.length) {
    note.push(['Warning signs:']);
    for (const s of r.signals) note.push([`• ${s.evidence} (${POLICY} ${s.rule})`]);
  } else {
    note.push(['No warning signs: the standard checks still apply.']);
  }
  if (r.status.state === 'ON_HOLD' && r.status.missing.length) note.push([`To verify: ${r.status.missing.join('; ')}.`]);
  note.push(["Record each step in the Payment gate panel of this issue. The full new account is kept only in the app's storage."]);
  return note;
}

/**
 * An ordinary ticket (an email that reached the service desk, say) gives an account that is not on file
 * for the one supplier it points to (9-dec). When Jira creates it, the trigger sets this property, so
 * the "Payment gate" entry shows by itself in the issue sidebar, and says why in a comment. Nothing is
 * held on a guess: a person checks the form and logs it.
 */
export const SUGGEST_PROP = 'payment-gate-suggest';

export function suggestNote(supplier: string, newAccounts: string[]): Note {
  const what = newAccounts.length === 1
    ? `an account for ${supplier} that is not the one on file (${newAccounts[0]})`
    : `${newAccounts.length} accounts for ${supplier} that are not on file (${newAccounts.join(', ')}): the person who logs it picks the one asked for`;
  return [
    [`${HEAD}this ticket gives ${what}. Nothing is held yet.`],
    ['If it is a bank-detail change, open the Payment gate panel of this issue: the form is filled in from this ticket. Check it, then log it to hold the supplier.'],
  ];
}

/** A change the gate did not apply (another change is open, or the supplier is unknown). */
export function notAppliedNote(message: string): Note {
  return [[`${HEAD}not applied. ${message}`]];
}

/** One verification step, and where the change stands after it. */
export function stepNote(event: string, by: string, status: ChangeStatus, newAccount: string, closed = false): Note {
  const note: Note = [[`${HEAD}${event}. Recorded by `, person(by), '.']];
  if (status.state === 'ON_HOLD') {
    note.push([`Still ON HOLD.${status.missing.length ? ` Missing: ${status.missing.join('; ')}.` : ''}`]);
  } else if (status.state === 'VERIFIED') {
    note.push([`VERIFIED: ${newAccount} is now the account on file, and the gate no longer holds payments to this supplier.`]);
  } else {
    note.push([`REJECTED: ${status.reason} ${newAccount} is blocked for this supplier; the account on file stays the payable one.`]);
  }
  if (closed) note.push(['The gate moved this issue to Done.']);
  return note;
}
