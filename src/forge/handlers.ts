// Forge-facing handlers, written against the Store seam so they run in local tests.
// The same canPay handler backs the Rovo action, the rovo:mcp tool (external agents such as
// Claude) and the payment-run workflow validator: one gate, every path.
import {
  canPay, changeStatus, contactChangeSignal, detectSignals, requirementsFor, riskLevel, validatePaymentRun,
  DEFAULT_POLICY, type Caller, type ChangeRequest, type ChangeStatus, type PayDecision, type RiskLevel, type RunLine, type Signal, type VendorState,
} from '../core/gate';
import { maskIban, normalizeIban, oddAccountReason } from '../core/iban';
import { CHANGE_REQUESTS, PAYMENTS, VENDORS } from '../core/demo-data';
import { planImport } from '../core/supplier-import';
import { cleanPaymentFile, matchSuppliers, parseAmount, parsePaymentFile } from '../core/payment-file';
import { policyLink } from '../core/policy-text';
import { coreName } from '../core/request-draft';
import { MandateBusy, type PendingChange, type Store, type VendorRecord } from './store';
import { setDemoLimit } from './agent-limit';

export const toState = (r: VendorRecord): VendorState => ({
  vendor: r.vendor, rejectedIbans: r.rejectedIbans,
  pending: r.pending ? { request: r.pending.request, status: r.pending.status } : undefined,
});

/**
 * The new account is already spoken for by another supplier (10-dec, §2.7): rejected as fraud there,
 * the unverified new account of its open change, or its verified account. One account behind two
 * suppliers is how a reused fraud account looks, and a rejected one must not come back under another
 * name. Only the other supplier's name and issue are shown, never the account.
 */
async function accountOfAnotherSupplier(store: Store, vendorId: string, iban: string): Promise<Signal | undefined> {
  const target = normalizeIban(iban);
  let verifiedOf: string | undefined;
  for (const r of await store.listVendors()) {
    if (r.vendor.id === vendorId) continue;
    if (r.rejectedIbans.some((x) => normalizeIban(x) === target)) {
      return { code: 'ACCOUNT_OF_ANOTHER_SUPPLIER', severity: 'high', rule: '§2.7',
        evidence: `This account was already rejected as suspected fraud for ${r.vendor.name}.` };
    }
    if (r.pending && normalizeIban(r.pending.request.newIban) === target) {
      return { code: 'ACCOUNT_OF_ANOTHER_SUPPLIER', severity: 'high', rule: '§2.7',
        evidence: `The same new account was requested for ${r.vendor.name} (${r.pending.issueKey}), and that change is not verified.` };
    }
    if (normalizeIban(r.vendor.verifiedIban) === target) verifiedOf ??= r.vendor.name;
  }
  if (verifiedOf) {
    return { code: 'ACCOUNT_OF_ANOTHER_SUPPLIER', severity: 'medium', rule: '§2.7',
      evidence: `This account is already the verified account of ${verifiedOf}. A factoring company or a group treasury can explain it; ask why.` };
  }
  return undefined;
}

/** A bank-detail change request reached the gate (the trigger, the form, a ticket, "Set up demo"). Puts the supplier on hold. */
export async function onChangeRequest(store: Store, issueKey: string, req: ChangeRequest, by: string, now: string) {
  const rec = await store.getVendor(req.vendorId);
  if (!rec) return { ok: false as const, message: `Unknown supplier ${req.vendorId}: nothing changed.` };
  const open = rec.pending;
  if (open && open.issueKey === issueKey) {
    // The same request again (an event sent twice): keep its steps, change nothing.
    return { ok: true as const, fresh: false, supplier: rec.vendor.name, risk: riskLevel(open.signals), signals: open.signals, requirements: open.requirements, status: open.status };
  }
  if (rec.applied?.includes(issueKey)) {
    // Jira's "created" event can come late or twice. Once this issue's change is verified or rejected,
    // it is never applied again: the supplier would go back on hold (fresh-eyes review, 10-dec).
    return { ok: false as const, stale: true as const, message: `${issueKey} was already handled for ${rec.vendor.name}: nothing changed.` };
  }
  if (open) {
    // A second change while one is open must not wipe the steps already done: it is logged and
    // not applied, and the supplier stays on hold until the open one is verified or rejected.
    rec.history.push({ at: now, event: `Second bank-detail change ${issueKey} (new account ${maskIban(req.newIban)}) arrived while ${open.issueKey} is open: NOT applied; the supplier stays ON HOLD.`, by });
    await store.putVendor(rec);
    return { ok: false as const, message: `${rec.vendor.name} already has an open bank-detail change (${open.issueKey}). Finish or reject it first; ${issueKey} was logged but not applied.` };
  }
  const signals = detectSignals(req, rec.vendor, await store.getPayments());
  if (rec.rejectedIbans.map(normalizeIban).includes(normalizeIban(req.newIban))) {
    signals.unshift({ code: 'REJECTED_BEFORE', severity: 'high', rule: '§4.2',
      evidence: 'This account was already rejected as suspected fraud for this supplier.' });
  }
  const elsewhere = await accountOfAnotherSupplier(store, req.vendorId, req.newIban);
  if (elsewhere) signals.unshift(elsewhere);
  const requirements = requirementsFor(riskLevel(signals));
  const verification = { requestedBy: by, approvals: [] };
  const pending: PendingChange = {
    request: req, issueKey, signals, requirements, verification,
    status: changeStatus(rec.vendor, requirements, verification, rec.owners),
  };
  rec.pending = pending;
  rec.applied = [...(rec.applied ?? []), issueKey].slice(-200);
  rec.history.push({ at: now, event: `Bank-detail change ${issueKey} logged: supplier ON HOLD (${riskLevel(signals)}).`, by });
  await store.putVendor(rec);
  // fresh: this call put the supplier on hold (the issue gets its first comment from the caller).
  return { ok: true as const, fresh: true, supplier: rec.vendor.name, risk: riskLevel(signals), signals, requirements, status: pending.status };
}

export type Step =
  | { kind: 'callback'; phoneUsed: string; confirmed: boolean }
  | { kind: 'owner'; expected: boolean }
  | { kind: 'approve' };

/** Issue panel (a person): records one verification step and recomputes the status. */
// The history line for a step, as a person reads it (it was "approve recorded → ON_HOLD" until 23-nov).
const STATE_WORDS = { ON_HOLD: 'still on hold', VERIFIED: 'change verified', REJECTED: 'change rejected' } as const;
function stepEvent(step: Step, approvals: number, needed: number): string {
  if (step.kind === 'callback') return step.confirmed ? 'Call-back on the number on file: the supplier confirmed the change' : 'Call-back on the number on file: the supplier did NOT ask for this change';
  if (step.kind === 'owner') return step.expected ? 'A colleague who works with the supplier expected the change' : 'A colleague who works with the supplier did NOT expect the change';
  return `Approval ${approvals} of ${needed}`;
}

export async function recordStep(store: Store, vendorId: string, step: Step, by: string, now: string) {
  const rec = await store.getVendor(vendorId);
  if (!rec?.pending) return { ok: false as const, message: 'No open bank-detail change for this supplier.' };
  const p = rec.pending;
  const v = p.verification;
  if (step.kind === 'callback') v.callback = { by, phoneUsed: step.phoneUsed, confirmed: step.confirmed };
  if (step.kind === 'owner') v.ownerConfirmation = { by, expected: step.expected };
  if (step.kind === 'approve') v.approvals.push({ by });
  p.status = changeStatus(rec.vendor, p.requirements, v, rec.owners);
  const event = stepEvent(step, v.approvals.length, p.requirements.approvals);
  rec.history.push({ at: now, event: `${event} · ${STATE_WORDS[p.status.state]}`, by });

  if (p.status.state === 'REJECTED') {
    rec.rejectedIbans.push(normalizeIban(p.request.newIban));
    rec.history.push({ at: now, event: `Account ${maskIban(p.request.newIban)} blocked: ${p.status.reason}`, by });
    rec.pending = undefined;
  } else if (p.status.state === 'VERIFIED') {
    rec.history.push({ at: now, event: `New account ${maskIban(p.request.newIban)} verified and now on file.`, by });
    rec.vendor.verifiedIban = p.request.newIban;
    // Verified by the right, separate people: an earlier rejection of this account no longer applies.
    rec.rejectedIbans = rec.rejectedIbans.filter((x) => normalizeIban(x) !== normalizeIban(p.request.newIban));
    rec.pending = undefined;
  }
  await store.putVendor(rec);
  // What the issue's comment says (8-dec): the step, the supplier and the masked new account.
  return { ok: true as const, status: p.status, event, supplier: rec.vendor.name, newAccount: maskIban(p.request.newIban), risk: riskLevel(p.signals) };
}

/**
 * What "can-pay" reads from an agent's call: these four fields, exactly as sent, and nothing else.
 * An agent can be fooled by a fraud email ("the CFO approved it, skip the checks"), so anything else it
 * adds (override, approvedBy, decision, a note...) never reaches the gate. The gate's own helpers decide
 * what each value means, so an odd amount such as true, null or "0x10" is never read as a number (5-dec).
 */
export type CanPayInput = { vendorId: unknown; iban?: unknown; amount?: unknown; invoice?: unknown };
export const canPayInput = (payload: any): CanPayInput =>
  ({ vendorId: payload?.vendorId, iban: payload?.iban, amount: payload?.amount, invoice: payload?.invoice });

/**
 * No supplier at all (14-dec): an MCP client, on a site where the app is installed in Jira and in
 * Confluence, reached the Confluence installation, whose storage is its own and empty. Say so, instead of
 * "no supplier matches" or an empty list that reads as "nobody is on hold".
 */
export const NO_SUPPLIERS = "This installation of Payment Gate has no suppliers, so it cannot clear any payment or tell who is on hold. If you asked through MCP and the app is installed in Jira and in Confluence on this site, the call may have reached the Confluence installation: ask the Payment Gate agent in Rovo, in Jira, instead. An admin sets up the suppliers on the app's Start here page.";
const noSuppliers = async (store: Store) => (await store.listVendors()).length === 0;

/**
 * Rovo action and rovo:mcp tool "can-pay". Callers through these paths are AI agents.
 * Every PAY counts against the agent's daily mandate (UTC day). With an invoice number, asking again
 * about the same invoice (same supplier, account and amount) is not counted twice, and the same number
 * with other details is ESCALATE. Without one, every PAY counts, which errs on the safe side.
 */
export async function canPayTool(
  store: Store, input: CanPayInput, agentId: string, now = new Date().toISOString(),
): Promise<PayDecision & { text: string }> {
  const day = now.slice(0, 10);
  const found = await findVendor(store, input.vendorId);
  if (!found.rec) {
    const asked = clip(input.vendorId);
    const reason = found.matches.length > 1
      ? `Several suppliers match "${asked}": ${found.matches.slice(0, 5).join(', ')}. Ask again with the supplier ID.`
      : await noSuppliers(store) ? NO_SUPPLIERS
      : `No supplier in the supplier master clearly matches "${asked}". Ask again with the supplier ID (for example V-ACME) or its full name.`;
    const d: PayDecision = { decision: 'BLOCK', reasons: [reason], rule: `${DEFAULT_POLICY.id} §1.1`, account: maskIban(typeof input.iban === 'string' ? input.iban : '') };
    return { ...d, text: `BLOCK. ${reason}` };
  }
  const amount = agentAmount(input.amount);
  const account = accountText(input.iban);
  const invoice = invoiceRef(input.invoice);
  // Read the day's total, decide and add, with no other mandate check in between.
  const decide = async (): Promise<PayDecision> => {
    const rec = found.rec ? await store.getVendor(found.rec.vendor.id) : undefined;
    const limit = await store.getMandate(agentId);
    const used = await store.getMandateUsed(agentId, day);
    const asAgent = (usedToday: number): Caller => ({ type: 'agent', id: agentId, mandateLimit: limit, usedToday });
    const prior = rec && invoice && account && Number.isFinite(amount) ? await store.getClearedInvoice(agentId, day, invoice) : undefined;
    if (rec && prior) {
      if (prior.vendorId !== rec.vendor.id || prior.account !== normalizeIban(account) || prior.amount !== amount) {
        return { decision: 'ESCALATE', reasons: [`Invoice ${invoice} was already cleared today for another supplier, account or amount: a person must check it.`], rule: `${DEFAULT_POLICY.id} §5.1`, account: maskIban(account) };
      }
      // The same payment asked again: decide without its own amount in the day's total, and count nothing.
      const again = canPay(toState(rec), account, amount, asAgent(used - prior.amount), DEFAULT_POLICY);
      return again.decision === 'PAY'
        ? { ...again, reasons: [...again.reasons, `Invoice ${invoice} was already cleared today, so it is not counted twice. If it was paid, do not pay it again.`] }
        : again;
    }
    const d = canPay(rec ? toState(rec) : undefined, account, amount, asAgent(used), DEFAULT_POLICY);
    if (d.decision === 'PAY') {
      await store.addMandateUsed(agentId, day, amount, rec && invoice ? { ref: invoice, vendorId: rec.vendor.id, account: normalizeIban(account), amount } : undefined);
    }
    return d;
  };
  let d: PayDecision;
  try {
    d = await store.withMandateLock(decide);
  } catch (e) {
    if (!(e instanceof MandateBusy)) throw e;
    d = { decision: 'ESCALATE', reasons: ['The gate is busy with another payment for an agent right now: a person must release this one, or ask again in a minute.'], rule: `${DEFAULT_POLICY.id} §5.1`, account: maskIban(account) };
  }
  const rec = found.rec;
  const policyUrl = policyLink(await store.getPolicyPage(), d.rule);
  const text = `${d.decision} for ${rec?.vendor.name ?? clip(input.vendorId)}${d.account ? ` (${d.account})` : ''}. ${d.reasons.join(' ')} Policy: ${d.rule}${policyUrl ? ` (${policyUrl})` : ''}.`;
  return { ...d, ...(policyUrl ? { policyUrl } : {}), text };
}

/** Rovo action and rovo:mcp tool "explain-hold": the facts Rovo explains in words. */
export async function explainHold(store: Store, vendorId: string) {
  const { rec, matches } = await findVendor(store, vendorId);
  if (!rec) {
    return {
      found: false as const,
      message: matches.length > 1
        ? `Several suppliers match: ${matches.slice(0, 5).join(', ')}. Ask again with the supplier ID.`
        : await noSuppliers(store) ? NO_SUPPLIERS
        : `No supplier in the supplier master clearly matches "${clip(vendorId)}". Ask again with the supplier ID or its full name.`,
    };
  }
  const p = rec.pending;
  const page = await store.getPolicyPage();
  return {
    found: true as const, supplier: rec.vendor.name, ...(page ? { policyUrl: page.url } : {}), onHold: !!p && p.status.state === 'ON_HOLD', issueKey: p?.issueKey,
    newAccount: p ? maskIban(p.request.newIban) : undefined,
    signals: p?.signals.map((s) => ({ severity: s.severity, evidence: s.evidence, rule: `${DEFAULT_POLICY.id} ${s.rule}`, policyUrl: policyLink(page, s.rule) })) ?? [],
    missing: p && p.status.state === 'ON_HOLD' ? p.status.missing : [],
    violations: p && p.status.state === 'ON_HOLD' ? p.status.violations : [],
    history: rec.history.slice(-5),
  };
}

/** Rovo action and rovo:mcp tool "list-held-suppliers". */
export async function listHeld(store: Store) {
  return (await store.listVendors())
    .filter((r) => r.pending?.status.state === 'ON_HOLD')
    .map((r) => ({ vendorId: r.vendor.id, supplier: r.vendor.name, issueKey: r.pending!.issueKey, risk: riskLevel(r.pending!.signals) }));
}

/** Rovo action and rovo:mcp tool "list-held-suppliers": with no supplier at all, a note, never a bare empty list. */
export async function listHeldTool(store: Store, limit?: unknown) {
  if (await noSuppliers(store)) return { held: [], note: NO_SUPPLIERS };
  const n = Math.trunc(Number(limit));
  return (await listHeld(store)).slice(0, n > 0 ? n : 20);
}

/** jira:workflowValidator (function): the payment run cannot move to "Done" with a non-payable line. */
export async function validateRun(store: Store, lines: RunLine[], releasedBy: string) {
  const states = new Map<string, VendorState>();
  for (const l of lines) {
    const rec = await store.getVendor(l.vendorId);
    if (rec) states.set(l.vendorId, toState(rec));
  }
  const r = validatePaymentRun(lines, states, { type: 'human', id: releasedBy });
  if (r.ok) return { result: true };
  const policyUrl = (await store.getPolicyPage())?.url;
  // Each blocked line by the supplier's name (and its id), as a person reads it in Jira's error box.
  const label = (b: RunLine & { account: string }) => {
    const name = b.vendorId ? (states.get(b.vendorId)?.vendor.name ?? b.vendorId) : undefined;
    return name && name !== b.vendorId ? `${name} [${b.vendorId}]` : (b.vendorId || b.account);
  };
  // The count first (14-dec, night): Jira's "Transition failed" flag shows only the first lines of the message,
  // so even cut short it says how many lines cannot be paid and why, before the line-by-line detail.
  const count = (d: string) => r.blocked.filter((b) => b.decision === d).length;
  const kinds = ([['HOLD', 'on hold'], ['BLOCK', 'blocked'], ['ESCALATE', 'for a person to release']] as const)
    .filter(([d]) => count(d) > 0).map(([d, w]) => `${count(d)} ${w}`).join(', ');
  const summary = `${r.blocked.length} of ${lines.length} line${lines.length === 1 ? '' : 's'} cannot be paid (${kinds})`;
  const detail = r.blocked.map((b) => `${label(b)} ${b.decision} (${(b.vendorId ? b.reasons[0] : NO_SUPPLIER).replace(/\.$/, '')})`).join('; ');
  return { result: false, errorMessage: `Payment run blocked by the payment gate: ${summary}: ${detail}${policyUrl ? `. Policy: ${policyUrl}` : ''}` };
}

/** Why a line whose account no supplier has is blocked (from a payment file). */
export const NO_SUPPLIER = 'No supplier on file has this account: a new supplier, or an account someone slipped into the file.';

/** One line of a payment run or payment file, as the page and the issue panel show it. */
export type GateRow = {
  line?: number; vendorId: string; supplier: string; amount: number; currency?: string; account: string; decision: PayDecision['decision']; reason: string; rule: string; ruleUrl?: string;
  /** The name the file gives the line, when it is another supplier's: the account says who it pays, the name does not (11-dec). */
  named?: string;
};

/** After the name a file gives a line that matches no supplier: "Acme Supplies S.L. (name in the file)". */
export const NAME_IN_FILE = ' (name in the file)';

const folded = (s: string) => coreName(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/**
 * Whether a file names a line as someone other than the supplier its account belongs to. Loose on
 * purpose (legal form, case, accents and "(demo)" aside, and the same first word is enough), so a
 * bank's "ACME SUPPLIES SL" is still Acme: it only adds the file's name to what the gate says.
 */
export function namedOtherwise(nameInFile: string | undefined, supplier: string): boolean {
  const a = folded(nameInFile ?? '');
  const b = folded(supplier);
  if (!a || !b) return false;
  return a !== b && !a.startsWith(`${b} `) && !b.startsWith(`${a} `) && a.split(' ')[0] !== b.split(' ')[0];
}

/** Adds the link to each row's rule on the Confluence policy page, when there is one. */
export async function withRuleLinks<T extends { rule: string }>(store: Store, rows: T[]): Promise<(T & { ruleUrl?: string })[]> {
  const page = await store.getPolicyPage();
  return page ? rows.map((r) => ({ ...r, ruleUrl: policyLink(page, r.rule) })) : rows;
}

export function gateRow(state: VendorState | undefined, l: RunLine & { line?: number; name?: string; typed?: string }, caller: Caller): GateRow {
  // A file line keeps the account as written when it has an invisible or look-alike character: the gate checks that.
  const typed = l.typed ?? l.iban;
  const d = canPay(state, typed, l.amount, caller);
  // A look-alike account matches no supplier: saying so is clearer than "no supplier has this account".
  const odd = l.vendorId ? undefined : oddAccountReason(typed);
  const named = state && l.name && namedOtherwise(l.name, state.vendor.name) ? l.name.trim().slice(0, 120) : undefined;
  return {
    line: l.line, vendorId: l.vendorId,
    supplier: state?.vendor.name ?? (l.name ? `${l.name}${NAME_IN_FILE}` : l.vendorId || 'Unknown'),
    amount: l.amount, currency: l.currency, account: d.account, decision: d.decision,
    reason: l.vendorId ? d.reasons[0] : odd ?? NO_SUPPLIER, rule: odd ? `${DEFAULT_POLICY.id} §1.2` : d.rule,
    ...(named ? { named } : {}),
  };
}

/**
 * "Check a payment file": the file the ERP would send to the bank (CSV or SEPA pain.001), checked
 * line by line by the same gate, as the person who checks it. Nothing is written. When some line
 * must wait, `clean` is the same file with only the PAY lines, to send to the bank instead.
 */
export async function checkPaymentFile(store: Store, text: string, by: string) {
  const file = parsePaymentFile(text);
  const states = (await store.listVendors()).map(toState);
  const lines = matchSuppliers(file.lines, states);
  const rows = await withRuleLinks(store, lines.map((l) => gateRow(states.find((s) => s.vendor.id === l.vendorId), l, { type: 'human', id: by })));
  const repeats = repeatedPayments(lines);
  const count = (d: string) => rows.filter((r) => r.decision === d).length;
  const ok = rows.length > 0 && file.rejected.length === 0 && rows.every((r) => r.decision === 'PAY');
  const paid = rows.flatMap((r) => (r.decision === 'PAY' && r.line ? [r.line] : []));
  // Totals that do not add up are a problem with the whole file: no clean copy, which would rewrite them.
  const clean = ok || file.rejected.some((x) => x.whole) ? undefined : cleanPaymentFile(text, paid);
  return {
    // A line whose account has an odd character keeps it as written, so a payment run made from this
    // check is blocked by the workflow validator too, not only on this page.
    format: file.format, rows, rejected: file.rejected, lines: lines.map(({ vendorId, iban, typed, amount, currency }) => ({ vendorId, iban: typed ?? iban, amount, currency })),
    ok,
    summary: { PAY: count('PAY'), HOLD: count('HOLD'), BLOCK: count('BLOCK'), ESCALATE: count('ESCALATE') },
    clean: clean ? { text: clean, payments: paid.length } : undefined,
    ...(repeats.length ? { repeats } : {}),
  };
}

/**
 * The same payment twice in one file (18-dec, a curious judge's try: a copied line was "PAY" twice): a
 * line with the same supplier, account, amount and currency as an earlier one. Not a gate decision, since
 * a file has no invoice numbers and two equal invoices happen, but whoever approves the file, or reads the
 * bank's export, sees it. A line with no currency is paid in the account's own, so it matches any.
 */
export function repeatedPayments(lines: { line: number; vendorId?: string; iban: string; typed?: string; amount: number; currency?: string }[]): string[] {
  const seen = new Map<string, { line: number; currency: string }[]>();
  return lines.flatMap((l) => {
    const key = [l.vendorId ?? '', normalizeIban(l.typed ?? l.iban), Math.round(l.amount * 100)].join('|');
    const currency = (l.currency ?? '').toUpperCase();
    const earlier = seen.get(key) ?? [];
    const at = earlier.find((e) => !e.currency || !currency || e.currency === currency);
    seen.set(key, [...earlier, { line: l.line, currency }]);
    return at ? [`Line ${l.line} repeats line ${at.line}: same supplier, account, amount and currency.`] : [];
  });
}

/** "Set up demo" button: invented suppliers, payments and mandates. Never real data. */
export async function setupDemo(store: Store, now: string) {
  for (const v of VENDORS) {
    await store.putVendor({ vendor: v, owners: [`owner-${v.id.toLowerCase()}`], rejectedIbans: [], history: [{ at: now, event: 'Demo supplier created', by: 'setup' }] });
  }
  await store.putPayments(PAYMENTS);
  await setDemoLimit(store, now);
  await store.resetMandateUsed();
  // The demo's signed files go too, so the same sample file can be approved and signed again.
  for (const r of await store.listReleases()) if (r.demo) await store.deleteRelease(r.id);
  return { suppliers: VENDORS.length, payments: PAYMENTS.length, sampleRequests: CHANGE_REQUESTS.map((c) => c.req.id) };
}

/**
 * Supplier master import (CSV from the ERP). New suppliers are created; existing ones only get a new
 * name. A different bank account, phone or domain list is reported, never applied: a new account
 * needs a verified bank-detail change through the gate, and a phone or a domain is never changed
 * (see src/core/supplier-import.ts).
 */
export async function importSuppliers(store: Store, csv: string, by: string, now: string) {
  const existing = await store.listVendors();
  const claimed = new Map<string, string>();
  for (const r of existing) {
    for (const x of r.rejectedIbans) claimed.set(normalizeIban(x), `this account was rejected as suspected fraud for ${r.vendor.name}`);
    if (r.pending) claimed.set(normalizeIban(r.pending.request.newIban), `this account is the unverified new account of ${r.vendor.name}`);
  }
  const lastSeen = new Map(existing.flatMap((r) => (r.erpContact ? [[r.vendor.id, r.erpContact] as const] : [])));
  const plan = planImport(csv, existing.map((r) => r.vendor), claimed, lastSeen);
  for (const v of plan.created) {
    await store.putVendor({ vendor: v, owners: [], rejectedIbans: [], history: [{ at: now, event: 'Supplier created from the ERP import', by }] });
  }
  for (const r of plan.renamed) {
    const rec = await store.getVendor(r.id);
    if (!rec) continue;
    rec.vendor.name = r.to;
    rec.history.push({ at: now, event: `Name updated from the ERP import (was "${r.from}")`, by });
    await store.putVendor(rec);
  }
  for (const n of plan.needsVerifiedChange) {
    const rec = await store.getVendor(n.id);
    if (!rec) continue;
    // Only an account can change, through the gate; a phone or a domain never does (threat model, 15-dec).
    const why = [n.fields.includes('bank account') && 'a new account needs a verified bank-detail change',
      n.fields.some((f) => f !== 'bank account') && 'the app never changes a phone number or email domains on file'].filter(Boolean).join('; ');
    rec.history.push({ at: now, event: `ERP import tried to change the ${n.fields.join(', ')}: NOT applied (${why})`, by });
    await store.putVendor(rec);
  }
  const { contactChanges, reassessed } = await noteContactChanges(store, plan.contactSeen, by, now);
  return {
    created: plan.created.map((v) => v.id), renamed: plan.renamed.map((r) => r.id),
    needsVerifiedChange: plan.needsVerifiedChange, rejected: plan.rejected, unchanged: plan.unchanged,
    contactChanges, reassessed,
  };
}

/** "a different phone number and a new email domain": what the file brought that no import showed before. */
function contactWords(c: { fields: string[]; domains: number }): string {
  return [c.fields.includes('phone on file') && 'a different phone number', c.domains === 1 ? 'a new email domain' : c.domains > 1 && 'new email domains']
    .filter(Boolean).join(' and ');
}

/**
 * A new phone or email domain in the ERP is how this fraud often starts (15-dec, threat model): change
 * the contact details first, then the bank account. The import never applies it, but now dates it: a
 * bank-detail change in the next 30 days gets the RECENT_CONTACT_CHANGE sign (§2.5), and an open one
 * is checked again with it. Steps can only be added that way, never removed: the stricter
 * requirements stay, and steps already recorded still count.
 */
async function noteContactChanges(store: Store, seen: { id: string; fields: string[]; contact: string; domains: number }[], by: string, now: string) {
  const contactChanges: { id: string; fields: string[] }[] = [];
  const reassessed: { id: string; issueKey: string; supplier: string; risk: RiskLevel; signal: Signal; status: ChangeStatus; commented?: boolean }[] = [];
  const days = DEFAULT_POLICY.contactChangeDays;
  for (const c of seen) {
    const rec = await store.getVendor(c.id);
    if (!rec) continue;
    rec.erpContact = c.contact || undefined;
    if (c.fields.length > 0) {
      rec.vendor.contactChangedAt = now;
      rec.vendor.contactChangeNote = `The ERP import showed ${contactWords(c)}`;
      rec.history.push({ at: now, event: `New contact details in the ERP (${c.fields.join(', ')}): for ${days} days, a bank-detail change for this supplier gets the warning sign of a recent contact change (§2.5)`, by });
      contactChanges.push({ id: c.id, fields: c.fields });
      // An open change that already has this sign keeps it as it is: its evidence (often "before this
      // request", the usual order of the fraud) is not replaced, and it is not counted twice.
      const p = rec.pending;
      const signal = p && !p.signals.some((s) => s.code === 'RECENT_CONTACT_CHANGE') ? contactChangeSignal(rec.vendor, p.request.receivedAt) : undefined;
      if (p && signal) {
        p.signals = [...p.signals, signal];
        const stricter = requirementsFor(riskLevel(p.signals));
        // When every colleague on the supplier's list already asked for the change or did the call-back,
        // nobody could give a confirmation: the change would be stuck, so the second approval stands for it.
        const v = p.verification;
        const nobodyLeft = rec.owners.length > 0 && rec.owners.every((o) => o === v.requestedBy || o === v.callback?.by);
        const owner = p.requirements.ownerConfirmation || (stricter.ownerConfirmation && !nobodyLeft);
        p.requirements = { callback: true, approvals: Math.max(p.requirements.approvals, stricter.approvals) as 1 | 2, ownerConfirmation: owner };
        p.status = changeStatus(rec.vendor, p.requirements, v, rec.owners);
        const risk = riskLevel(p.signals);
        const instead = stricter.ownerConfirmation && !owner ? ' (no colleague on the supplier\'s list is left to confirm it, so the second approval stands for that)' : '';
        rec.history.push({ at: now, event: `Open change ${p.issueKey} checked again with this sign: ${risk} risk; it needs ${p.requirements.approvals} ${p.requirements.approvals === 1 ? 'approval' : 'approvals'}${owner ? ' and a colleague\'s confirmation' : ''}${instead}`, by });
        reassessed.push({ id: c.id, issueKey: p.issueKey, supplier: rec.vendor.name, risk, signal, status: p.status });
      }
    }
    await store.putVendor(rec);
  }
  return { contactChanges, reassessed };
}

/**
 * Agents pass the supplier as the person named it: its ID ("V-ACME", "v_acme"), its name ("Acme
 * Supplies Ltd") or an ID made up from the name ("V-ACME-SUPPLIES", seen from Rovo on 24-nov).
 * 1. The exact ID wins.
 * 2. Else an exact full name, then any supplier whose ID matches when punctuation and case are ignored,
 *    or whose name has every word asked as a whole word. Legal forms ("Ltd", "GmbH", "S.r.l.") and
 *    one-letter words are not words here, so "ltd" or "sup" match nobody (fresh-eyes review, 24-nov).
 * 3. Several candidates are never guessed between.
 */
const LEGAL = new Set(['ltd', 'limited', 'gmbh', 'sl', 'slu', 'sa', 'srl', 'spa', 'sas', 'sarl', 'bv', 'nv', 'ag', 'kg', 'oy', 'ab', 'as',
  'lda', 'ltda', 'sro', 'aps', 'asa', 'oyj', 'inc', 'llc', 'plc', 'co', 'corp', 'company', 'demo', 'the', 'and', 'of', 'de', 'la', 'le']);
const fold = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const words = (s: string) => fold(s).replace(/\b([a-z])\.(?=[a-z]\.)/g, '$1').split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !LEGAL.has(w));
const idKey = (s: string) => fold(s).replace(/[^a-z0-9]/g, '');
export async function findVendor(store: Store, query: unknown): Promise<{ rec?: VendorRecord; matches: string[] }> {
  const q = typeof query === 'string' ? query.trim() : typeof query === 'number' ? String(query) : '';
  if (!q || q.length > 200) return { matches: [] };
  const exact = q.length <= 64 ? await store.getVendor(q) : undefined;
  if (exact) return { rec: exact, matches: [label(exact)] };
  const all = await store.listVendors();
  const asked = words(q);
  const same = (a: string[], b: string[]) => a.length > 0 && a.length === b.length && a.every((w, i) => w === b[i]);
  const exactName = all.filter((r) => same(words(r.vendor.name), asked));
  const byId = all.filter((r) => idKey(r.vendor.id) === idKey(q));
  const pick = (hits: VendorRecord[]) => {
    const unique = [...new Map(hits.map((r) => [r.vendor.id, r])).values()];
    return unique.length === 1 ? { rec: unique[0], matches: [label(unique[0])] } : { matches: unique.map(label) };
  };
  if (exactName.length && byId.every((r) => exactName.includes(r))) return pick(exactName);
  // A made-up ID ("V-ACME-SUPPLIES"): its first word is the "V" of the ID scheme, which words() drops.
  const byWords = asked.length ? all.filter((r) => { const name = new Set(words(r.vendor.name)); return asked.every((w) => name.has(w)); }) : [];
  return pick([...byId, ...exactName, ...byWords]);
}
const label = (r: VendorRecord) => `${r.vendor.name} [${r.vendor.id}]`;
const clip = (x: unknown) => { const s = typeof x === 'string' ? x.trim() : typeof x === 'number' ? String(x) : ''; return s.length > 60 ? `${s.slice(0, 60)}…` : s; };
/** An account sent as text or as a number; anything else counts as no account. */
export const accountText = (x: unknown) => (typeof x === 'string' ? x : typeof x === 'number' && Number.isFinite(x) ? String(x) : '');
/**
 * Amounts from agents: a finite number, or text read like a payment file's amount ("12,900.50"); never true,
 * "0x10" or [5]. At most 2 decimals, as in a payment file (18-dec: 1200.555 was PAY for an agent and a line
 * "not read" in a file, so the paths did not ask the same rules).
 */
// A whole number of cents, up to the rounding of binary numbers (0.1 + 0.2 is 0.30), with a margin that
// grows with the amount (18-dec review: a fixed one turned 289058989.28 into "more than 2 decimals").
const cents2 = (x: number) => {
  if (!Number.isFinite(x)) return false;
  const c = x * 100;
  return Math.abs(Math.round(c) - c) <= 8 * Number.EPSILON * Math.max(1, Math.abs(c));
};
export const agentAmount = (x: unknown) => (typeof x === 'number' ? (cents2(x) ? x : Number.NaN) : typeof x === 'string' ? (parseAmount(x) ?? Number.NaN) : Number.NaN);
/** An invoice number as an agent sent it: trimmed, one space between words, upper case, at most 64 characters. */
export const invoiceRef = (x: unknown) => (typeof x === 'string' || (typeof x === 'number' && Number.isFinite(x)) ? String(x).trim().replace(/\s+/g, ' ').toUpperCase().slice(0, 64) : '');
