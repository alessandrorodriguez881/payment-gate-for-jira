// What the app does on a real Jira site, on top of the tested handlers:
//  - "Set up demo": invented suppliers and payments in storage, plus one Jira issue per sample
//    request and one payment-run issue. The trigger then puts the suppliers on hold, as in real use.
//  - The issue view: for a bank-detail change, the panel model; for a payment run, the gate's
//    decision on every line (the same check the workflow validator runs before "Done").
//  - Demo personas: with one account a judge cannot show separation of duties, so on the invented
//    suppliers only, the panel can be viewed "as" an invented role. Real suppliers ignore it.
//  - The page's own inputs (20-nov): a form to report a bank-detail change on any supplier, and a
//    payment file (CSV or SEPA pain.001) checked by the gate and turned into a payment-run issue.
import { randomUUID } from 'node:crypto';
import { type ChangeRequest, type RunLine } from '../core/gate';
import { makeIban, maskIban, normalizeIban } from '../core/iban';
import { CHANGE_REQUESTS, PAYMENTS, VENDORS } from '../core/demo-data';
import { checkPaymentFile, gateRow, onChangeRequest, recordStep, setupDemo, toState, withRuleLinks, type GateRow, type Step } from './handlers';
import { policyLink } from '../core/policy-text';
import { publishPolicyPage, type PolicyPageResult } from './policy-page';
import type { ConfluencePort } from './confluence';
import { panelModel, type PanelModel } from './panel-model';
import type { JiraPort } from './jira';
import type { Store } from './store';

export const REQUEST_PROP = 'payment-gate-request';
export const RUN_PROP = 'payment-run-lines';

/**
 * What a request issue carries: the structured request plus, for the demo, who logged it, or for the
 * form, the one-time token that says who submitted it.
 */
export type RequestProp = ChangeRequest & { loggedBy?: string; formToken?: string };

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

export function splitRequest(prop: RequestProp): { req: ChangeRequest; loggedBy?: string; formToken?: string } {
  const { loggedBy, formToken, ...req } = prop;
  return { req, loggedBy, formToken };
}

/** Trigger body: a new issue that carries a request puts its supplier on hold. */
export async function onIssueCreatedFor(store: Store, jira: JiraPort, issueKey: string, creator: string, now: string) {
  const prop = await jira.getProperty<RequestProp>(issueKey, REQUEST_PROP);
  if (!prop) return { ok: false as const, message: 'Not a bank-detail change request.' };
  const { req, loggedBy, formToken } = splitRequest(prop);
  // Who logged it comes from Jira (the issue's creator). The "loggedBy" field is an issue property
  // anyone with edit rights could set, so it is only honoured for the invented demo suppliers,
  // where it names a demo persona (jury, 19-nov). An issue made by the form was created by the app,
  // so the person comes from app storage, through the token, and only for the issue it was made for.
  const form = formToken ? await store.getFormSubmission(formToken) : undefined;
  const fromForm = form && (!form.issueKey || form.issueKey === issueKey) ? form.by : undefined;
  const by = fromForm ?? (loggedBy && DEMO_VENDORS.has(req.vendorId) ? loggedBy : creator);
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
export async function setupSite(store: Store, jira: JiraPort, now: string, confluence?: ConfluencePort) {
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
        `New account: ${maskIban(req.newIban)} (the full IBAN is in this issue's request data, not in this text).`,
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
  // The policy page in Confluence: optional, it never makes the setup fail.
  const policy: PolicyPageResult | undefined = confluence ? await publishPolicyPage(store, confluence, now) : undefined;
  return { ok: true as const, project: project.key, created, reapplied, issues: map, policy };
}

export type RunRow = GateRow;

export type IssueView =
  | { kind: 'none' }
  | { kind: 'change'; vendorId: string; demo: boolean; personas: { id: string; label: string }[]; actingAs?: string; model: PanelModel; policyUrl?: string }
  | { kind: 'run'; ok: boolean; rows: RunRow[]; policyUrl?: string };

/** Everything the issue panel shows, for one viewer. */
export async function issueView(store: Store, jira: JiraPort, issueKey: string, accountId: string, actingAs?: string): Promise<IssueView> {
  const prop = await jira.getProperty<RequestProp>(issueKey, REQUEST_PROP);
  if (prop) {
    const rec = await store.getVendor(prop.vendorId);
    const demo = DEMO_VENDORS.has(prop.vendorId);
    const viewer = viewerFor(accountId, prop.vendorId, actingAs);
    let model = panelModel(rec, viewer);
    // If the supplier's open change is another issue, show its state but offer no buttons here: a step
    // pressed on this issue would be refused (fresh-eyes review, 21-nov).
    if (rec?.pending && rec.pending.issueKey !== issueKey) {
      model = {
        ...model, actions: [], steps: model.steps.map((s) => ({ ...s, youCan: false, whyNot: undefined })),
        headline: { ...model.headline, subtitle: `This request is not the open change: ${rec.pending.issueKey} is, and its steps are done there. ${model.headline.subtitle}` },
      };
    }
    // Each warning sign links to its section of the policy page in Confluence, once it exists.
    const page = await store.getPolicyPage();
    if (page) model = { ...model, signals: model.signals.map((s) => ({ ...s, ruleUrl: policyLink(page, s.rule) })) };
    return { kind: 'change', vendorId: prop.vendorId, demo, personas: demo ? [...PERSONAS] : [], actingAs: viewer === accountId ? undefined : actingAs, model, policyUrl: page?.url };
  }
  const lines = await jira.getProperty<RunLine[]>(issueKey, RUN_PROP);
  if (lines) {
    const rows: RunRow[] = [];
    // Runs created before 20-nov carry no currency: take it from the supplier's scheduled payment.
    const scheduled = await store.getPayments();
    for (const l of lines) {
      const rec = l.vendorId ? await store.getVendor(l.vendorId) : undefined;
      const currency = l.currency ?? scheduled.find((p) => p.vendorId === l.vendorId)?.currency;
      rows.push(gateRow(rec ? toState(rec) : undefined, { ...l, currency }, { type: 'human', id: accountId }));
    }
    return { kind: 'run', ok: rows.every((r) => r.decision === 'PAY'), rows: await withRuleLinks(store, rows), policyUrl: (await store.getPolicyPage())?.url };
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

/** The suppliers the form can pick from (real ones from the ERP import, and the demo ones). */
export async function supplierChoices(store: Store) {
  return (await store.listVendors())
    .map((r) => ({ id: r.vendor.id, name: r.vendor.name, openChange: r.pending?.issueKey }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export type ChangeForm = { vendorId: string; newIban: string; senderEmail: string; message: string; phoneInRequest?: string; vopResult?: ChangeRequest['vopResult'] };
const VOP = ['match', 'close_match', 'no_match', 'not_available'];

/**
 * "Report a bank-detail change": what a clerk does when the email arrives. The app creates the Jira
 * issue (with the request as an issue property, as "Set up demo" does) and puts the supplier on hold
 * at once. The person who submitted the form is the requester for separation of duties: it is kept in
 * app storage under a one-time token, so the trigger reads the same person (Jira would say "the app").
 */
export async function reportChange(store: Store, jira: JiraPort, form: ChangeForm, accountId: string, now: string, token: string = randomUUID()) {
  const rec = form?.vendorId ? await store.getVendor(String(form.vendorId)) : undefined;
  if (!rec) return { ok: false as const, message: 'Pick a supplier from the list.' };
  const newIban = normalizeIban(String(form.newIban ?? ''));
  if (!/^[A-Z]{2}[0-9A-Z]{6,32}$/.test(newIban)) return { ok: false as const, message: 'Write the new IBAN from the request (country code first, for example DE89...).' };
  const senderEmail = String(form.senderEmail ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderEmail)) return { ok: false as const, message: 'Write the email address the request came from.' };
  const message = String(form.message ?? '').trim().slice(0, 2000);
  if (!message) return { ok: false as const, message: 'Paste the text of the request (the email or letter).' };
  if (rec.pending) {
    return { ok: false as const, message: `${rec.vendor.name} already has an open bank-detail change (${rec.pending.issueKey}). Finish or reject it first, or add this one as a comment there.` };
  }
  const project = await jira.findProject();
  if (!project) return { ok: false as const, message: 'No Jira project found. Create any project (for example "Supplier payments", key PAY) first.' };

  const phone = String(form.phoneInRequest ?? '').trim().slice(0, 40);
  const req: ChangeRequest = {
    id: `REQ-${token.slice(0, 8)}`, vendorId: rec.vendor.id, newIban, senderEmail, receivedAt: now, message,
    phoneInRequest: phone || undefined, vopResult: VOP.includes(String(form.vopResult)) ? form.vopResult : 'not_available',
  };
  await store.putFormSubmission(token, { by: accountId });
  const issueKey = await jira.createIssue({
    project,
    summary: `Bank-detail change: ${rec.vendor.name}`,
    description: [
      `From: ${senderEmail}`,
      `New account: ${maskIban(newIban)} (the full IBAN is in this issue's request data, not in this text).`,
      `Message: "${message}"`,
      'Logged with the "Report a bank-detail change" form on the Payment gate page.',
    ],
    properties: [{ key: REQUEST_PROP, value: { ...req, formToken: token } satisfies RequestProp }],
  });
  await store.putFormSubmission(token, { by: accountId, issueKey });
  const r = await onChangeRequest(store, issueKey, req, accountId, now);
  if (!r.ok) return { ok: false as const, message: r.message, issueKey };
  const missing = r.status.state === 'ON_HOLD' ? r.status.missing : [];
  return { ok: true as const, issueKey, supplier: rec.vendor.name, risk: r.risk, state: r.status.state, signals: r.signals.map((s) => s.evidence), missing };
}

/**
 * "Check a payment file", then "Create the payment run": the checked lines become a payment-run
 * issue, which the workflow validator stops at "Done" while any line is not PAY. A file with an
 * unreadable line is not turned into a run: every line must be checked, or none goes.
 */
export async function runFromFile(store: Store, jira: JiraPort, text: string, accountId: string, now: string) {
  const check = await checkPaymentFile(store, text, accountId);
  if (check.rejected.length) return { ok: false as const, message: `Fix the file first: ${check.rejected.map((r) => `line ${r.line}: ${r.reason}`).join(' ')}` };
  if (!check.rows.length) return { ok: false as const, message: 'The file has no payments.' };
  const project = await jira.findProject();
  if (!project) return { ok: false as const, message: 'No Jira project found. Create any project (for example "Supplier payments", key PAY) first.' };
  const s = check.summary;
  const issueKey = await jira.createIssue({
    project,
    summary: `Payment run from a ${check.format === 'csv' ? 'CSV' : 'SEPA pain.001'} file (${now.slice(0, 10)}): ${check.rows.length} payments`,
    description: [
      `Checked by the payment gate when it was created: ${s.PAY} PAY, ${s.HOLD} HOLD, ${s.BLOCK} BLOCK, ${s.ESCALATE} ESCALATE.`,
      'Moving this run to Done (releasing it) is blocked while any line goes to a supplier on hold, to an account that is not the verified one, or to an account no supplier has.',
    ],
    properties: [{ key: RUN_PROP, value: check.lines }],
  });
  return { ok: true as const, issueKey, summary: s };
}

/** A sample payment file built from the demo data, so a judge can try the check in one click. */
export function samplePaymentFile(format: 'csv' | 'pain.001'): string {
  const v = (id: string) => VENDORS.find((x) => x.id === id)!;
  const name = (id: string) => v(id).name.replace(' (demo)', '');
  const fraud = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req.newIban;
  const lines = [
    { name: name('V-BLUE'), iban: v('V-BLUE').verifiedIban, amount: '12900.00' },
    { name: name('V-LUMA'), iban: v('V-LUMA').verifiedIban, amount: '3150.00' },
    { name: name('V-NORD'), iban: v('V-NORD').verifiedIban, amount: '6400.00' },
    { name: name('V-ACME'), iban: fraud, amount: '48250.00' },
    // Orbis, but to an account that is in no supplier record: as if someone had edited the ERP.
    { name: name('V-ORBI'), iban: makeIban('FR', '99990' + '08880' + '00000000888' + '88'), amount: '22000.00' },
  ];
  if (format === 'csv') return ['name;iban;amount;currency', ...lines.map((l) => `${l.name};${l.iban};${l.amount};EUR`)].join('\n');
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const tx = lines.map((l, i) => [
    '      <CdtTrfTxInf>',
    `        <PmtId><EndToEndId>DEMO-${i + 1}</EndToEndId></PmtId>`,
    `        <Amt><InstdAmt Ccy="EUR">${l.amount}</InstdAmt></Amt>`,
    `        <Cdtr><Nm>${esc(l.name)}</Nm></Cdtr>`,
    `        <CdtrAcct><Id><IBAN>${l.iban}</IBAN></Id></CdtrAcct>`,
    '      </CdtTrfTxInf>',
  ].join('\n'));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">',
    '  <CstmrCdtTrfInitn>',
    `    <GrpHdr><MsgId>DEMO-RUN</MsgId><NbOfTxs>${lines.length}</NbOfTxs></GrpHdr>`,
    '    <PmtInf>',
    ...tx,
    '    </PmtInf>',
    '  </CstmrCdtTrfInitn>',
    '</Document>',
  ].join('\n');
}
