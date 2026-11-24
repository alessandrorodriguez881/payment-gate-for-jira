// Forge-facing handlers, written against the Store seam so they run in local tests.
// The same canPay handler backs the Rovo action, the rovo:mcp tool (external agents such as
// Claude) and the payment-run workflow validator: one gate, every path.
import {
  canPay, changeStatus, detectSignals, requirementsFor, riskLevel, validatePaymentRun,
  DEFAULT_POLICY, type Caller, type ChangeRequest, type PayDecision, type RunLine, type VendorState,
} from '../core/gate';
import { maskIban, normalizeIban } from '../core/iban';
import { CHANGE_REQUESTS, PAYMENTS, VENDORS } from '../core/demo-data';
import { planImport } from '../core/supplier-import';
import { matchSuppliers, parsePaymentFile } from '../core/payment-file';
import { policyLink } from '../core/policy-text';
import { MandateBusy, type PendingChange, type Store, type VendorRecord } from './store';

export const toState = (r: VendorRecord): VendorState => ({
  vendor: r.vendor, rejectedIbans: r.rejectedIbans,
  pending: r.pending ? { request: r.pending.request, status: r.pending.status } : undefined,
});

/** Trigger: a "bank detail change" request was created in Jira. Puts the supplier on hold. */
export async function onChangeRequest(store: Store, issueKey: string, req: ChangeRequest, by: string, now: string) {
  const rec = await store.getVendor(req.vendorId);
  if (!rec) return { ok: false as const, message: `Unknown supplier ${req.vendorId}: nothing changed.` };
  const open = rec.pending;
  if (open && open.issueKey === issueKey) {
    // The same request again (an event sent twice): keep its steps, change nothing.
    return { ok: true as const, risk: riskLevel(open.signals), signals: open.signals, requirements: open.requirements, status: open.status };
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
  const requirements = requirementsFor(riskLevel(signals));
  const verification = { requestedBy: by, approvals: [] };
  const pending: PendingChange = {
    request: req, issueKey, signals, requirements, verification,
    status: changeStatus(rec.vendor, requirements, verification, rec.owners),
  };
  rec.pending = pending;
  rec.history.push({ at: now, event: `Bank-detail change ${issueKey} logged: supplier ON HOLD (${riskLevel(signals)}).`, by });
  await store.putVendor(rec);
  return { ok: true as const, risk: riskLevel(signals), signals, requirements, status: pending.status };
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
  rec.history.push({ at: now, event: `${stepEvent(step, v.approvals.length, p.requirements.approvals)} · ${STATE_WORDS[p.status.state]}`, by });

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
  return { ok: true as const, status: p.status };
}

/**
 * Rovo action and rovo:mcp tool "can-pay". Callers through these paths are AI agents.
 * Every PAY counts against the agent's daily mandate (UTC day): asking twice for the same
 * payment counts twice, which errs on the safe side.
 */
export async function canPayTool(
  store: Store, input: { vendorId: string; iban?: string; amount?: number }, agentId: string, now = new Date().toISOString(),
): Promise<PayDecision & { text: string }> {
  const day = now.slice(0, 10);
  const found = await findVendor(store, input.vendorId);
  if (!found.rec && found.matches.length > 1) {
    const d: PayDecision = { decision: 'BLOCK', reasons: [`Several suppliers match "${String(input.vendorId)}": ${found.matches.join(', ')}. Ask again with the supplier ID.`], rule: `${DEFAULT_POLICY.id} §1.1`, account: maskIban(String(input.iban ?? '')) };
    return { ...d, text: `BLOCK. ${d.reasons[0]}` };
  }
  // Read the day's total, decide and add, with no other mandate check in between.
  const decide = async (): Promise<PayDecision> => {
    const rec = found.rec ? await store.getVendor(found.rec.vendor.id) : undefined;
    const caller: Caller = { type: 'agent', id: agentId, mandateLimit: await store.getMandate(agentId), usedToday: await store.getMandateUsed(agentId, day) };
    const d = canPay(rec ? toState(rec) : undefined, input.iban ?? '', Number(input.amount), caller, DEFAULT_POLICY);
    if (d.decision === 'PAY') await store.addMandateUsed(agentId, day, Number(input.amount));
    return d;
  };
  let d: PayDecision;
  try {
    d = await store.withMandateLock(decide);
  } catch (e) {
    if (!(e instanceof MandateBusy)) throw e;
    d = { decision: 'ESCALATE', reasons: ['The gate is busy with another payment for an agent right now: a person must release this one, or ask again in a minute.'], rule: `${DEFAULT_POLICY.id} §5.1`, account: maskIban(String(input.iban ?? '')) };
  }
  const rec = found.rec;
  const policyUrl = policyLink(await store.getPolicyPage(), d.rule);
  const text = `${d.decision} for ${rec?.vendor.name ?? input.vendorId} (${d.account}). ${d.reasons.join(' ')} Policy: ${d.rule}${policyUrl ? ` (${policyUrl})` : ''}.`;
  return { ...d, ...(policyUrl ? { policyUrl } : {}), text };
}

/** Rovo action and rovo:mcp tool "explain-hold": the facts Rovo explains in words. */
export async function explainHold(store: Store, vendorId: string) {
  const { rec, matches } = await findVendor(store, vendorId);
  if (!rec) return { found: false as const, ...(matches.length > 1 ? { message: `Several suppliers match: ${matches.join(', ')}. Ask again with the supplier ID.` } : {}) };
  const p = rec.pending;
  const page = await store.getPolicyPage();
  return {
    found: true as const, supplier: rec.vendor.name, onHold: !!p && p.status.state === 'ON_HOLD', issueKey: p?.issueKey,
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
  return { result: false, errorMessage: `Payment run blocked by the payment gate: ${r.blocked.map((b) => `${label(b)} ${b.decision} (${(b.vendorId ? b.reasons[0] : NO_SUPPLIER).replace(/\.$/, '')})`).join('; ')}${policyUrl ? `. Policy: ${policyUrl}` : ''}` };
}

/** Why a line whose account no supplier has is blocked (from a payment file). */
export const NO_SUPPLIER = 'No supplier on file has this account: a new supplier, or an account someone slipped into the file.';

/** One line of a payment run or payment file, as the page and the issue panel show it. */
export type GateRow = { line?: number; vendorId: string; supplier: string; amount: number; currency?: string; account: string; decision: PayDecision['decision']; reason: string; rule: string; ruleUrl?: string };

/** Adds the link to each row's rule on the Confluence policy page, when there is one. */
export async function withRuleLinks<T extends { rule: string }>(store: Store, rows: T[]): Promise<(T & { ruleUrl?: string })[]> {
  const page = await store.getPolicyPage();
  return page ? rows.map((r) => ({ ...r, ruleUrl: policyLink(page, r.rule) })) : rows;
}

export function gateRow(state: VendorState | undefined, l: RunLine & { line?: number; name?: string }, caller: Caller): GateRow {
  const d = canPay(state, l.iban, l.amount, caller);
  return {
    line: l.line, vendorId: l.vendorId,
    supplier: state?.vendor.name ?? (l.name ? `${l.name} (name in the file)` : l.vendorId || 'Unknown'),
    amount: l.amount, currency: l.currency, account: d.account, decision: d.decision,
    reason: l.vendorId ? d.reasons[0] : NO_SUPPLIER, rule: d.rule,
  };
}

/**
 * "Check a payment file": the file the ERP would send to the bank (CSV or SEPA pain.001), checked
 * line by line by the same gate, as the person who checks it. Nothing is written.
 */
export async function checkPaymentFile(store: Store, text: string, by: string) {
  const file = parsePaymentFile(text);
  const states = (await store.listVendors()).map(toState);
  const lines = matchSuppliers(file.lines, states);
  const rows = await withRuleLinks(store, lines.map((l) => gateRow(states.find((s) => s.vendor.id === l.vendorId), l, { type: 'human', id: by })));
  const count = (d: string) => rows.filter((r) => r.decision === d).length;
  return {
    format: file.format, rows, rejected: file.rejected, lines: lines.map(({ vendorId, iban, amount, currency }) => ({ vendorId, iban, amount, currency })),
    ok: rows.length > 0 && file.rejected.length === 0 && rows.every((r) => r.decision === 'PAY'),
    summary: { PAY: count('PAY'), HOLD: count('HOLD'), BLOCK: count('BLOCK'), ESCALATE: count('ESCALATE') },
  };
}

/** "Set up demo" button: invented suppliers, payments and mandates. Never real data. */
export async function setupDemo(store: Store, now: string) {
  for (const v of VENDORS) {
    await store.putVendor({ vendor: v, owners: [`owner-${v.id.toLowerCase()}`], rejectedIbans: [], history: [{ at: now, event: 'Demo supplier created', by: 'setup' }] });
  }
  await store.putPayments(PAYMENTS);
  await store.putMandate('*', 25_000);
  await store.resetMandateUsed();
  return { suppliers: VENDORS.length, payments: PAYMENTS.length, sampleRequests: CHANGE_REQUESTS.map((c) => c.req.id) };
}

/**
 * Supplier master import (CSV from the ERP). New suppliers are created; existing ones only get a new
 * name. A different bank account, phone or domain list is reported, never applied: it needs a
 * verified bank-detail change through the gate (see src/core/supplier-import.ts).
 */
export async function importSuppliers(store: Store, csv: string, by: string, now: string) {
  const existing = await store.listVendors();
  const claimed = new Map<string, string>();
  for (const r of existing) {
    for (const x of r.rejectedIbans) claimed.set(normalizeIban(x), `this account was rejected as suspected fraud for ${r.vendor.name}`);
    if (r.pending) claimed.set(normalizeIban(r.pending.request.newIban), `this account is the unverified new account of ${r.vendor.name}`);
  }
  const plan = planImport(csv, existing.map((r) => r.vendor), claimed);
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
    rec.history.push({ at: now, event: `ERP import tried to change the ${n.fields.join(', ')}: NOT applied, needs a verified bank-detail change`, by });
    await store.putVendor(rec);
  }
  return {
    created: plan.created.map((v) => v.id), renamed: plan.renamed.map((r) => r.id),
    needsVerifiedChange: plan.needsVerifiedChange, rejected: plan.rejected, unchanged: plan.unchanged,
  };
}

/**
 * Agents pass the supplier as the person named it: its ID ("V-ACME"), its name ("Acme Supplies") or
 * an ID made up from the name ("V-ACME-SUPPLIES", seen from Rovo on 24-nov). The exact ID wins; else a
 * single supplier whose name contains the words. Several matches are never guessed between.
 */
const squash = (s: string) => s.toLowerCase().replace(/\(demo\)/g, '').replace(/[^a-z0-9]/g, '');
export async function findVendor(store: Store, query: unknown): Promise<{ rec?: VendorRecord; matches: string[] }> {
  const q = String(query ?? '').trim();
  if (!q) return { matches: [] };
  const exact = (await store.getVendor(q)) ?? (await store.getVendor(q.toUpperCase()));
  if (exact) return { rec: exact, matches: [`${exact.vendor.name} [${exact.vendor.id}]`] };
  const words = squash(q.replace(/^v-/i, ''));
  if (words.length < 3) return { matches: [] };
  const hits = (await store.listVendors()).filter((r) => squash(r.vendor.name).includes(words));
  const matches = hits.map((r) => `${r.vendor.name} [${r.vendor.id}]`);
  return hits.length === 1 ? { rec: hits[0], matches } : { matches };
}
