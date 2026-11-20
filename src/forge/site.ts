// What the app does on a real Jira site, on top of the tested handlers:
//  - "Set up demo": invented suppliers and payments in storage, plus one Jira issue per sample
//    request and one payment-run issue. The trigger then puts the suppliers on hold, as in real use.
//  - The issue view: for a bank-detail change, the panel model; for a payment run, the gate's
//    decision on every line (the same check the workflow validator runs before "Done").
//  - Demo personas: with one account a judge cannot show separation of duties, so on the invented
//    suppliers only, the panel can be viewed "as" an invented role. Real suppliers ignore it.
import { canPay, type ChangeRequest, type RunLine } from '../core/gate';
import { maskIban } from '../core/iban';
import { CHANGE_REQUESTS, PAYMENTS, VENDORS } from '../core/demo-data';
import { onChangeRequest, recordStep, setupDemo, toState, type Step } from './handlers';
import { panelModel, type PanelModel } from './panel-model';
import type { JiraPort } from './jira';
import type { Store } from './store';

export const REQUEST_PROP = 'payment-gate-request';
export const RUN_PROP = 'payment-run-lines';

/** What a request issue carries: the structured request plus, for the demo, who logged it. */
export type RequestProp = ChangeRequest & { loggedBy?: string };

export const PERSONAS = [
  { id: 'demo-ap-clerk', label: 'AP clerk (logged the request)' },
  { id: 'demo-treasury', label: 'Treasury (does the call-back)' },
  { id: 'demo-owner', label: 'Colleague who works with this supplier' },
  { id: 'demo-controller', label: 'Controller (approver)' },
  { id: 'demo-cfo', label: 'CFO (second approver)' },
] as const;

const DEMO_VENDORS = new Set(VENDORS.map((v) => v.id));

/**
 * The requests "Set up demo" opens in Jira: the classic fraud (Acme), the quiet fraud (Orbis) and a
 * routine legit change (Nordlicht). Bluewave and Luma stay payable on purpose, so the payment run and
 * the agent scene show every answer: PAY, HOLD and, above the agent's mandate, ESCALATE. The other
 * two samples (second billing domain, typo IBAN) are covered by the tests and the bench.
 */
export const SITE_DEMO_REQUESTS = ['CR-1', 'CR-2', 'CR-3'];

/** The id the gate sees: the real account, or an invented persona on an invented supplier. */
export function viewerFor(accountId: string, vendorId: string | undefined, actingAs?: string): string {
  if (!actingAs || !vendorId || !DEMO_VENDORS.has(vendorId)) return accountId;
  if (!PERSONAS.some((p) => p.id === actingAs)) return accountId;
  return actingAs === 'demo-owner' ? `owner-${vendorId.toLowerCase()}` : actingAs;
}

export function splitRequest(prop: RequestProp): { req: ChangeRequest; loggedBy?: string } {
  const { loggedBy, ...req } = prop;
  return { req, loggedBy };
}

/** Trigger body: a new issue that carries a request puts its supplier on hold. */
export async function onIssueCreatedFor(store: Store, jira: JiraPort, issueKey: string, creator: string, now: string) {
  const prop = await jira.getProperty<RequestProp>(issueKey, REQUEST_PROP);
  if (!prop) return { ok: false as const, message: 'Not a bank-detail change request.' };
  const { req, loggedBy } = splitRequest(prop);
  // Who logged it comes from Jira (the issue's creator). The "loggedBy" field is an issue property
  // anyone with edit rights could set, so it is only honoured for the invented demo suppliers,
  // where it names a demo persona (jury, 19-nov).
  const by = loggedBy && DEMO_VENDORS.has(req.vendorId) ? loggedBy : creator;
  return onChangeRequest(store, issueKey, req, by, now);
}

export function runLinesForDemo(): RunLine[] {
  return PAYMENTS.map((p) => ({ vendorId: p.vendorId, iban: VENDORS.find((v) => v.id === p.vendorId)!.verifiedIban, amount: p.amount, currency: p.currency }));
}

/**
 * "Set up demo" (re-runnable). Resets the invented suppliers, then makes sure every sample request
 * has its Jira issue. New issues are put on hold by the trigger; issues that already exist are
 * re-applied here, because Jira will not send a "created" event for them again. Issues left in
 * another project (the demo moved to a new PAY project) are not reused: new ones are created here.
 */
export async function setupSite(store: Store, jira: JiraPort, now: string) {
  const project = await jira.findProject();
  if (!project) {
    return { ok: false as const, message: 'No Jira project found. Create any project (for example "Supplier payments", key PAY) and press "Set up demo" again.' };
  }
  await setupDemo(store, now);
  const map = await store.getDemoIssues();
  const created: string[] = [];
  const reapplied: string[] = [];
  const reusable = async (k: string | undefined) => !!k && k.startsWith(`${project.key}-`) && (await jira.issueExists(k));

  for (const { req } of CHANGE_REQUESTS.filter((c) => SITE_DEMO_REQUESTS.includes(c.req.id))) {
    const vendor = VENDORS.find((v) => v.id === req.vendorId)!;
    const known = map[req.id];
    if (await reusable(known)) {
      await onChangeRequest(store, known, req, 'demo-ap-clerk', now);
      reapplied.push(known);
      continue;
    }
    const value: RequestProp = { ...req, loggedBy: 'demo-ap-clerk' };
    map[req.id] = await jira.createIssue({
      project,
      summary: `Bank-detail change: ${vendor.name} (${req.id})`,
      description: [
        `From: ${req.senderEmail}`,
        `New account: ${maskIban(req.newIban)} (full IBAN kept in the request data, never shown in full).`,
        `Message: "${req.message}"`,
        'Invented demo data: every company, person, phone number and account here is fictional.',
      ],
      properties: [{ key: REQUEST_PROP, value }],
    });
    created.push(map[req.id]);
  }

  const runKnown = map.RUN;
  if (!(await reusable(runKnown))) {
    map.RUN = await jira.createIssue({
      project,
      summary: 'Payment run 9-Dec-2026 (demo): 5 supplier payments',
      description: [
        'Moving this run to Done (releasing it) is blocked by the payment gate while any line goes to a supplier on hold or to an unverified account.',
        'Invented demo data.',
      ],
      properties: [{ key: RUN_PROP, value: runLinesForDemo() }],
    });
    created.push(map.RUN);
  }
  await store.putDemoIssues(map);
  return { ok: true as const, project: project.key, created, reapplied, issues: map };
}

export type RunRow = { vendorId: string; supplier: string; amount: number; currency?: string; account: string; decision: string; reason: string };

export type IssueView =
  | { kind: 'none' }
  | { kind: 'change'; vendorId: string; demo: boolean; personas: { id: string; label: string }[]; actingAs?: string; model: PanelModel }
  | { kind: 'run'; ok: boolean; rows: RunRow[] };

/** Everything the issue panel shows, for one viewer. */
export async function issueView(store: Store, jira: JiraPort, issueKey: string, accountId: string, actingAs?: string): Promise<IssueView> {
  const prop = await jira.getProperty<RequestProp>(issueKey, REQUEST_PROP);
  if (prop) {
    const rec = await store.getVendor(prop.vendorId);
    const demo = DEMO_VENDORS.has(prop.vendorId);
    const viewer = viewerFor(accountId, prop.vendorId, actingAs);
    // The panel belongs to this issue: if the supplier's open change is another issue, show that.
    return { kind: 'change', vendorId: prop.vendorId, demo, personas: demo ? [...PERSONAS] : [], actingAs: viewer === accountId ? undefined : actingAs, model: panelModel(rec, viewer) };
  }
  const lines = await jira.getProperty<RunLine[]>(issueKey, RUN_PROP);
  if (lines) {
    const rows: RunRow[] = [];
    // Runs created before 20-nov carry no currency: take it from the supplier's scheduled payment.
    const scheduled = await store.getPayments();
    for (const l of lines) {
      const rec = await store.getVendor(l.vendorId);
      const d = canPay(rec ? toState(rec) : undefined, l.iban, l.amount, { type: 'human', id: accountId });
      rows.push({ vendorId: l.vendorId, supplier: rec?.vendor.name ?? l.vendorId, amount: l.amount, currency: l.currency ?? scheduled.find((p) => p.vendorId === l.vendorId)?.currency, account: d.account, decision: d.decision, reason: d.reasons[0] });
    }
    return { kind: 'run', ok: rows.every((r) => r.decision === 'PAY'), rows };
  }
  return { kind: 'none' };
}

/** A button in the panel: records the step as the viewer (or the demo persona) and re-renders. */
export async function recordStepFor(store: Store, jira: JiraPort, issueKey: string, step: Step, accountId: string, now: string, actingAs?: string) {
  const prop = await jira.getProperty<RequestProp>(issueKey, REQUEST_PROP);
  if (!prop) return { ok: false as const, message: 'This issue is not a bank-detail change request.' };
  const rec = await store.getVendor(prop.vendorId);
  if (rec?.pending?.issueKey !== issueKey) return { ok: false as const, message: 'This request is no longer the open change for this supplier.' };
  // Never trust the button: only a step the panel offers this viewer is recorded. The panel offers
  // a step only if the gate's own rules accept it from this person (panel-model.ts).
  const viewer = viewerFor(accountId, prop.vendorId, actingAs);
  const offered = panelModel(rec, viewer).actions.some((a) => JSON.stringify(a.step) === JSON.stringify(step));
  if (!offered) return { ok: false as const, message: 'This step is not available to you on this request.' };
  const r = await recordStep(store, prop.vendorId, step, viewer, now);
  return { ...r, view: await issueView(store, jira, issueKey, accountId, actingAs) };
}
