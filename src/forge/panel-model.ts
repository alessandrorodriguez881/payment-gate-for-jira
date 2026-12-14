// What the issue panel shows to the person looking at it. Pure, so it is tested locally;
// the UI Kit component only renders this. Which buttons a viewer gets is decided by simulating
// the step with the same changeStatus() rules, so the panel can never offer a step the gate rejects.
import { changeStatus, riskLevel, type Severity, type Verification } from '../core/gate';
import { maskIban } from '../core/iban';
import type { Step } from './handlers';
import type { VendorRecord } from './store';

export type Tone = 'danger' | 'warning' | 'success' | 'neutral';

export interface PanelAction { label: string; step: Step }
/**
 * Who did a step, for the screen: a real Atlassian account is shown by UI Kit's User component (name
 * and avatar, subject to that person's privacy settings); a demo persona or the app by a readable name.
 */
export interface Who { name?: string; accountId?: string }
export interface PanelStep { label: string; done: boolean; by?: string; byWho?: Who; youCan: boolean; whyNot?: string }

export interface PanelModel {
  headline: { tone: Tone; title: string; subtitle: string };
  signals: { severity: Severity; text: string; rule: string; ruleUrl?: string }[];
  steps: PanelStep[];
  actions: PanelAction[];
  phoneOnFile?: string;   // shown so the caller never uses the number from the request
  history: { at: string; event: string; by: string; who: Who }[];
}

// Demo personas (site.ts PERSONAS) and the app's own entries, by name instead of their ids.
const NAMES: Record<string, string> = {
  'demo-ap-clerk': 'AP clerk (demo persona)', 'demo-treasury': 'Treasury (demo persona)',
  'demo-controller': 'Controller (demo persona)', 'demo-cfo': 'CFO (demo persona)', setup: 'Demo setup',
};
// Atlassian account ids: "712020:<uuid>" / "557058:<uuid>", or the older 24 hex characters.
const ACCOUNT_ID = /^(\d+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24})$/i;

export function who(id: string): Who {
  if (NAMES[id]) return { name: NAMES[id] };
  if (/^owner-v-/.test(id)) return { name: 'Colleague who works with the supplier (demo persona)' };
  if (ACCOUNT_ID.test(id)) return { accountId: id };
  return { name: id };
}

const ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
/** Warning signs strongest first, as the panel lists them; signs of the same strength keep the rule order. */
export const strongestFirst = <T extends { severity: Severity }>(signals: readonly T[]): T[] =>
  [...signals].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);

function newViolations(rec: VendorRecord, v: Verification): string[] {
  const p = rec.pending!;
  const s = changeStatus(rec.vendor, p.requirements, v, rec.owners);
  return s.state === 'ON_HOLD' ? s.violations : [];
}

function trial(rec: VendorRecord, viewer: string, step: Step): string | undefined {
  const p = rec.pending!;
  const before = new Set(newViolations(rec, p.verification));
  const v: Verification = structuredClone(p.verification);
  if (step.kind === 'callback') v.callback = { by: viewer, phoneUsed: step.phoneUsed, confirmed: step.confirmed };
  if (step.kind === 'owner') v.ownerConfirmation = { by: viewer, expected: step.expected };
  if (step.kind === 'approve') {
    if (v.approvals.some((a) => a.by === viewer)) return 'You have already approved this change.';
    v.approvals.push({ by: viewer });
  }
  return newViolations(rec, v).find((x) => !before.has(x));
}

export function panelModel(rec: VendorRecord | undefined, viewer: string): PanelModel {
  if (!rec) {
    return { headline: { tone: 'neutral', title: 'Unknown supplier', subtitle: 'This request does not match any supplier in the supplier master.' },
      signals: [], steps: [], actions: [], history: [] };
  }
  const history = rec.history.slice(-5).reverse().map((h) => ({ ...h, who: who(h.by) }));
  const p = rec.pending;
  if (!p || p.status.state !== 'ON_HOLD') {
    const last = rec.history[rec.history.length - 1];
    const rejected = /blocked/i.test(last?.event ?? '');
    return {
      headline: rejected
        ? { tone: 'neutral', title: `${rec.vendor.name}: change rejected`, subtitle: 'The new account is blocked: only a new request with every check can lift that. Payments go to the account on file.' }
        : { tone: 'success', title: `${rec.vendor.name}: payable`, subtitle: `Payments go to ${maskIban(rec.vendor.verifiedIban)}. No open bank-detail change.` },
      signals: [], steps: [], actions: [], history,
    };
  }

  const level = riskLevel(p.signals);
  const v = p.verification;
  const phone = rec.vendor.phoneOnFile;

  const callbackStep = (confirmed: boolean): Step => ({ kind: 'callback', phoneUsed: phone, confirmed });
  const steps: PanelStep[] = [];
  // The only colleague on file keeps the colleague step: had they done the call-back too, nobody could
  // confirm, and the change would stay on hold for good (execution review, 12-dec).
  const soleColleague = p.requirements.ownerConfirmation && !v.ownerConfirmation && rec.owners.length > 0
    && rec.owners.includes(viewer) && rec.owners.every((o) => o === viewer || o === v.requestedBy);
  const cbWhy = v.callback ? undefined : soleColleague
    ? 'You are the only colleague on file who works with this supplier: you confirm the change in the next step, so someone else does the call-back.'
    : trial(rec, viewer, callbackStep(true));
  steps.push({ label: `Call back the supplier on the number on file (${phone})`, done: !!v.callback, by: v.callback?.by, byWho: v.callback ? who(v.callback.by) : undefined, youCan: !v.callback && !cbWhy, whyNot: cbWhy });

  if (p.requirements.ownerConfirmation) {
    // No colleague list on file (an imported supplier): the gate accepts any third person, so the
    // panel offers it too; otherwise an elevated change could never be finished (fresh-eyes, 21-nov).
    const noList = rec.owners.length === 0;
    const isOwner = noList || rec.owners.includes(viewer);
    const why = v.ownerConfirmation ? undefined : isOwner ? trial(rec, viewer, { kind: 'owner', expected: true }) : 'Only a colleague who works with this supplier can confirm.';
    const label = noList
      ? 'A colleague who knows this supplier confirms they expected the change (no list on file: anyone but the requester and the caller)'
      : 'A colleague who works with this supplier confirms they expected the change';
    steps.push({ label, done: !!v.ownerConfirmation, by: v.ownerConfirmation?.by, byWho: v.ownerConfirmation ? who(v.ownerConfirmation.by) : undefined, youCan: !v.ownerConfirmation && !why, whyNot: why });
  }
  const approvalWhy = trial(rec, viewer, { kind: 'approve' });
  for (let i = 0; i < p.requirements.approvals; i++) {
    const a = v.approvals[i];
    const nextOpen = !a && i === v.approvals.length;
    steps.push({ label: `Approval ${i + 1} of ${p.requirements.approvals}`, done: !!a, by: a?.by, byWho: a ? who(a.by) : undefined, youCan: nextOpen && !approvalWhy, whyNot: nextOpen ? approvalWhy : undefined });
  }

  const actions: PanelAction[] = [];
  if (steps[0].youCan) {
    actions.push({ label: 'Supplier confirmed the change on the call-back', step: callbackStep(true) });
    actions.push({ label: 'Supplier did NOT ask for this change', step: callbackStep(false) });
  }
  if (p.requirements.ownerConfirmation && steps[1].youCan) {
    actions.push({ label: 'I expected this change', step: { kind: 'owner', expected: true } });
    actions.push({ label: 'I did not expect this change', step: { kind: 'owner', expected: false } });
  }
  if (steps.some((s) => s.label.startsWith('Approval') && s.youCan)) actions.push({ label: 'Approve', step: { kind: 'approve' } });

  return {
    headline: {
      tone: level === 'elevated' ? 'danger' : 'warning',
      title: `${rec.vendor.name} is ON HOLD`,
      subtitle: `Bank-detail change ${p.issueKey} to ${maskIban(p.request.newIban)} · ${level} risk · no payment to this supplier until it is verified`,
    },
    signals: strongestFirst(p.signals).map((s) => ({ severity: s.severity, text: s.evidence, rule: s.rule })),
    steps, actions, phoneOnFile: phone, history,
  };
}
