// Forge entry point: thin wiring from Forge events to the tested handlers (src/forge/*).
// Payload shapes to be confirmed on the dev site (17-nov-2026; see PLAN.md in the hackathon folder).
import Resolver from '@forge/resolver';
import { KvsStore } from './forge/kvs-store';
import { ForgeJira } from './forge/jira';
import { ForgeConfluence } from './forge/confluence';
import { publishPolicyPage } from './forge/policy-page';
import { canPayTool, explainHold, importSuppliers, listHeld, validateRun } from './forge/handlers';
import { checkPaymentFile } from './forge/handlers';
import { decodeUpload } from './core/payment-file';
import { issueView, onIssueCreatedFor, recordStepFor, reportChange, runFromFile, samplePaymentFile, setupSite, supplierChoices, RUN_PROP } from './forge/site';
import type { Step } from './forge/handlers';
import type { RunLine } from './core/gate';

const store = new KvsStore();
const jira = new ForgeJira();
const confluence = new ForgeConfluence();
const now = () => new Date().toISOString();
const accountOf = (context: any, payload?: any): string =>
  context?.principal?.accountId ?? context?.accountId ?? payload?.context?.accountId ?? 'unknown-agent';

/** trigger avi:jira:created:issue */
export async function onIssueCreated(event: any) {
  const key: string | undefined = event?.issue?.key;
  if (!key) return;
  const r = await onIssueCreatedFor(store, jira, key, event?.atlassianId ?? 'jira', now());
  if (r.ok) console.log(`payment-gate: ${key} put ${r.status.state} (${r.risk})`);
  else console.log(`payment-gate: ${key}: ${r.message}`);
}

/** Rovo actions, also exposed to external agents (Claude, Cursor…) through rovo:mcp. */
export async function canPayAction(payload: any, context: any) {
  return canPayTool(store, { vendorId: payload?.vendorId, iban: payload?.iban, amount: Number(payload?.amount) }, accountOf(context, payload));
}
export async function explainHoldAction(payload: any) {
  return explainHold(store, payload?.vendorId);
}
export async function listHeldAction(payload: any) {
  return (await listHeld(store)).slice(0, Number(payload?.limit) || 20);
}

/** jira:workflowValidator: the payment run cannot be released while any line is not payable. */
export async function validateRunFn(payload: any, context: any) {
  const key: string | undefined = payload?.issue?.key;
  try {
    const lines = key ? await jira.getProperty<RunLine[]>(key, RUN_PROP) : undefined;
    if (!lines) return { result: true }; // not a payment run: nothing for the gate to check
    return await validateRun(store, lines, accountOf(context, payload));
  } catch (e) {
    // Fail closed: if the gate cannot read the run or the suppliers, the run is not released.
    return { result: false, errorMessage: `The payment gate could not check this run (${String(e).slice(0, 120)}). Try again in a minute.` };
  }
}

/** UI Kit resolvers: the issue panel and the global "Payment gate" page. */
const resolver = new Resolver();
const fileText = (payload: any) => decodeUpload(String(payload?.text ?? ''));
resolver.define('getView', async ({ payload, context }: any) =>
  issueView(store, jira, context?.extension?.issue?.key, accountOf(context), payload?.actingAs));
resolver.define('recordStep', async ({ payload, context }: any) =>
  recordStepFor(store, jira, context?.extension?.issue?.key, payload?.step as Step, accountOf(context), now(), payload?.actingAs));
resolver.define('setupDemo', async () => setupSite(store, jira, now(), confluence));
resolver.define('listHeld', async () => ({ held: await listHeld(store), issues: await store.getDemoIssues() }));
resolver.define('importSuppliers', async ({ payload, context }: any) =>
  importSuppliers(store, String(payload?.csv ?? '').slice(0, 200_000), accountOf(context), now()));
resolver.define('listSuppliers', async () => supplierChoices(store));
resolver.define('reportChange', async ({ payload, context }: any) => reportChange(store, jira, payload?.form, accountOf(context), now()));
resolver.define('checkPaymentFile', async ({ payload, context }: any) => checkPaymentFile(store, fileText(payload), accountOf(context)));
resolver.define('runFromFile', async ({ payload, context }: any) => runFromFile(store, jira, fileText(payload), accountOf(context), now()));
resolver.define('samplePaymentFile', async ({ payload }: any) => samplePaymentFile(payload?.format === 'csv' ? 'csv' : 'pain.001'));
export const resolverHandler = resolver.getDefinitions();


/**
 * Web trigger for the developer's own end-to-end check from a terminal (dev site only; removed
 * before the app is shared). ?action=status | setup | can-pay&vendorId=V-ACME&amount=100
 */
export async function devCheck(request: any) {
  const q = (k: string): string | undefined => request?.queryParameters?.[k]?.[0];
  const action = q('action') ?? 'status';
  let body: unknown;
  if (action === 'setup') body = await setupSite(store, jira, now());
  else if (action === 'confluence') {
    try {
      const page = await store.getPolicyPage();
      body = { spaces: await confluence.listSpaces(), page, anchorsInView: page ? (await confluence.getPageView(page.id)).match(/id="[^"]*pg-s[^"]*"/g) : undefined };
    } catch (e) { body = { error: String(e) }; }
  } else if (action === 'policy') {
    body = await publishPolicyPage(store, confluence, now());
  }
  else if (action === 'can-pay') {
    const vendorId = q('vendorId') ?? 'V-ACME';
    const rec = await store.getVendor(vendorId);
    body = await canPayTool(store, { vendorId, iban: q('iban') ?? rec?.vendor.verifiedIban ?? '', amount: Number(q('amount') ?? 100) }, 'dev-check-agent');
  } else {
    const issues = await store.getDemoIssues();
    const views: Record<string, unknown> = {};
    for (const [id, key] of Object.entries(issues)) views[`${id} ${key}`] = await issueView(store, jira, key, 'dev-check');
    body = { held: await listHeld(store), views };
  }
  return { statusCode: 200, headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(body, null, 2) };
}
