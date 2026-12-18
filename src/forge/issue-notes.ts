// What the gate writes on the Jira issue of a bank-detail change (8-dec; mid-term jury: "the hold should
// show in Jira itself"): a comment when the supplier goes on hold, one per verification step, and the
// outcome. Plain data, so the tests read it without Forge: each paragraph is a list of pieces, text or
// a person (an Atlassian account becomes a mention; a demo persona is written by name).
import { DEFAULT_POLICY, type ChangeStatus, type RiskLevel, type Signal } from '../core/gate';
import { maskAccountsIn } from '../core/iban';
import { sectionOf } from '../core/policy-text';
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

/**
 * The bank's export of the payments already sent, checked when it reached Jira as an ordinary issue
 * (11-dec, site.ts: checkBankExport). The result on that issue, for Jira search (JQL:
 * paymentGateExport = FLAGGED): counts only, never an account. Like SUGGEST_PROP, it also says the
 * export was checked, so a repeated event writes nothing twice. The gate never reads it to decide.
 */
export const EXPORT_PROP = 'payment-gate-export';
export type ExportState = 'FLAGGED' | 'CLEAR' | 'UNREADABLE';
export type ExportStatus = { state: ExportState; payments: number; flagged: number; unreadable: number; repeated?: number };

/**
 * One flagged line of a bank export, as the comment shows it. `supplier`: the gate's own record, none
 * when no supplier is on file; `nameInFile`: what the export calls the payee; `account`: masked already.
 * `onVerifiedAccount`: paid to the verified account of a supplier on hold (site.ts says why it is flagged).
 */
export type ExportLine = {
  line?: number; supplier?: string; nameInFile?: string; account: string; amount: number; currency?: string;
  decision: string; reason: string; rule: string; onVerifiedAccount?: boolean;
};

const LISTED = 50;   // lines listed in one comment; a longer export says how many more
const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
/** Text quoted from the export (a name, a cell in a reason): any account in it masked, then cut short. */
const quoted = (s: string, max: number) => { const m = maskAccountsIn(s); return m.length > max ? `${m.slice(0, max - 3)}...` : m; };
/** The rule as the other comments cite it: "(AP-POL-07 §1.2)". */
const cite = (rule: string) => { const s = sectionOf(rule); return `(${s ? `${POLICY} §${s}` : rule})`; };

function flaggedLine(l: ExportLine): string {
  // With a supplier, nameInFile is there only when the export names the payment as someone else (11-dec).
  const payee = l.supplier
    ? `${l.supplier}${l.nameInFile ? ` (the export says ${quoted(l.nameInFile, 80)})` : ''}`
    : l.nameInFile ? `no supplier (the export says ${quoted(l.nameInFile, 80)})` : 'no supplier';
  const amount = `${money(l.amount)}${l.currency ? ` ${quoted(l.currency, 12)}` : ''}`;
  const held = l.onVerifiedAccount ? ' It went to the verified account on file, while the supplier was on hold.' : '';
  return `• ${l.line !== undefined ? `Line ${l.line}: ` : ''}${payee}, ${l.account}, ${amount}: ${l.decision}. ${l.reason} ${cite(l.rule)}${held}`;
}

/**
 * The comment on a bank export: how many payments are flagged, then each with the supplier (or "no
 * supplier"), the masked account, the amount, the gate's answer and its reason with the policy rule; then
 * the lines it could not read, as the page lists them. With neither, one line: every payment went to an
 * account the gate cleared. Every piece goes through maskAccountsIn, so no full account reaches Jira,
 * even one the export quotes in a name or a cell.
 */
export function exportNote(s: ExportStatus, flagged: ExportLine[], unreadable: { line: number; reason: string }[], repeats: string[] = []): Note {
  if (!s.flagged && !s.unreadable && !repeats.length) return [[`${HEAD}bank export checked: every payment (${s.payments}) went to an account the gate cleared.`]];
  const note: Note = [];
  const list = <T>(items: T[], show: (x: T) => string, max: number) => {
    for (const x of items.slice(0, max)) note.push([show(x)]);
    if (items.length > max) note.push([`And ${items.length - max} more: paste this export in the app's page (tab Payment files) to see every line.`]);
  };
  if (!s.flagged && !s.unreadable) note.push([`${HEAD}bank export checked: every payment (${s.payments}) went to an account the gate cleared.`]);
  if (s.flagged) {
    note.push([`${HEAD}bank export checked. ${s.flagged} of ${count(s.payments, 'payment')} flagged: the gate does not clear ${s.flagged === 1 ? 'it' : 'them'} (its answer is not PAY).`]);
    list(flagged, flaggedLine, LISTED);
  }
  if (s.unreadable) {
    const lines = `${count(s.unreadable, 'line')} could not be read, so ${s.unreadable === 1 ? 'it was' : 'they were'} not checked:`;
    const read = s.payments === 1 ? 'the payment it could read went to an account' : `the ${s.payments} payments it could read went to accounts`;
    note.push([s.flagged ? lines
      : s.payments ? `${HEAD}bank export checked: ${read} the gate cleared, but ${lines}`
      : `${HEAD}this bank export could not be read, so no payment in it was checked:`]);
    list(unreadable, (r) => `• Line ${r.line}: ${quoted(r.reason, 240)}`, 20);
    if (!s.payments) note.push(['The description must hold only the export, as the bank gives it: CSV with an IBAN and an amount column, or SEPA pain.001 XML.']);
  }
  // The same payment twice (18-dec): the account may be right and the money still lost.
  if (repeats.length) {
    note.push([`Paid twice? ${repeats.length === 1 ? 'One line repeats' : `${repeats.length} lines repeat`} an earlier one:`]);
    list(repeats, (r) => `• ${r}`, LISTED);
    note.push(['If they are not two invoices, ask the bank to recall one, and tell the supplier.']);
  }
  if (s.flagged) note.push(['These payments have already left the bank: the gate cannot stop or undo them. Check each one now: call the supplier on the number on file, and ask the bank whether it can recall the payment.']);
  return note.map((p) => p.map((x) => (typeof x === 'string' ? maskAccountsIn(x) : x)));
}

/** A change the gate did not apply (another change is open, or the supplier is unknown). */
export function notAppliedNote(message: string): Note {
  return [[`${HEAD}not applied. ${message}`]];
}

/**
 * A warning sign that came after the hold (15-dec): the ERP import showed new contact details for the
 * supplier of this open change, so the change is checked again. Steps can be added, never removed.
 */
export function laterSignNote(supplier: string, sign: Signal, risk: RiskLevel, status: ChangeStatus): Note {
  const note: Note = [[`${HEAD}new warning sign for ${supplier}: ${sign.evidence} (${POLICY} ${sign.rule})`]];
  const missing = status.state === 'ON_HOLD' && status.missing.length ? ` To verify: ${status.missing.join('; ')}.` : '';
  note.push([`This change is now ${risk} risk and stays ON HOLD.${missing}`]);
  return note;
}

/**
 * What an AI agent asked `can-pay` about this issue's supplier, and the gate's answer (16-dec,
 * agent-trail.ts). `agentId`: the account Forge gave the call, a mention when it is an Atlassian account;
 * otherwise no person is named. `account`: masked already, as the gate gives it. `missing`: what the
 * answer says is still missing, if anything.
 */
export type AgentAsk = {
  supplier: string; decision: 'HOLD' | 'BLOCK'; rule: string; reason?: string; missing: string[]; agentId: string;
  account?: string; amount?: number; currency?: string; invoice?: string;
};

/**
 * The comment for an AI agent's ask that the gate did not clear: who it acted for, what it asked and
 * the answer with its rule. Rovo and the MCP server reach the same function, so it says "an AI agent".
 * Every piece goes through maskAccountsIn, so no full account reaches Jira, even one the agent wrote
 * into the invoice number.
 */
export function agentAskNote(a: AgentAsk): Note {
  const amount = a.amount === undefined ? '' : ` ${money(a.amount)}${a.currency ? ` ${a.currency}` : ''}`;
  const asked = `asked to pay ${a.supplier}${amount}${a.account ? ` to ${a.account}` : ''}${a.invoice ? ` for invoice ${quoted(a.invoice, 64)}` : ''}.`;
  const answer = ` The gate answered ${a.decision} ${cite(a.rule)}${a.reason ? `: ${a.reason}` : '.'}`;
  const forWhom = who(a.agentId).accountId;
  const note: Note = [forWhom
    ? [`${HEAD}an AI agent, acting for `, { mention: forWhom }, `, ${asked}${answer}`]
    : [`${HEAD}an AI agent ${asked}${answer}`]];
  if (a.missing.length) note.push([`To verify: ${a.missing.join('; ')}.`]);
  note.push(['One comment a day per agent on this issue: later asks today are not repeated here.']);
  return note.map((p) => p.map((x) => (typeof x === 'string' ? maskAccountsIn(x) : x)));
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
