// Forge entry point: thin wiring from Forge events to the tested handlers (src/forge/*).
// Payload shapes to be confirmed on the dev site (17-nov-2026; see PLAN.md in the hackathon folder).
import Resolver from '@forge/resolver';
import api, { getAppContext, privacy, route } from '@forge/api';
import { KvsStore, kvsPrivacyStorage } from './forge/kvs-store';
import { ForgeJira } from './forge/jira';
import { ForgeConfluence } from './forge/confluence';
import { ForgeTeamworkGraph } from './forge/teamwork-graph';
import { supplierContext } from './forge/supplier-context';
import { publishPolicyPage } from './forge/policy-page';
import { canPayInput, canPayTool, explainHold, listHeld, listHeldTool } from './forge/handlers';
import { agentAccount } from './forge/caller';
import { agentTrail } from './forge/agent-trail';
import { checkPaymentFile } from './forge/handlers';
import { approveFile, approveRelease, releasesPage, verifyFile } from './forge/releases';
import { decodeUpload, fileTooBig } from './core/payment-file';
import { adminOnly, adminStatus, appIssue, importSuppliersFor, issueView, onIssueCreatedFor, paySupplier, recordStepFor, reportChange, reportFromIssue, runFromFile, samplePaymentFile, sampleSupplierCsv, setupSite, supplierChoices, tryItSite, takeIn, validateIssue } from './forge/site';
import type { Step } from './forge/handlers';
import { lookBack } from './forge/look-back';
import { agentLimitView, setAgentLimit } from './forge/agent-limit';
import { auditTrail, AUDIT_WHY } from './forge/audit';
import { siteCheck } from './forge/site-check';
import { reportPersonalData } from './forge/privacy';

const store = new KvsStore();
const jira = new ForgeJira();
const confluence = new ForgeConfluence();
const graph = new ForgeTeamworkGraph();
const now = () => new Date().toISOString();
const accountOf = (context: any, payload?: any): string =>
  context?.principal?.accountId ?? context?.accountId ?? payload?.context?.accountId ?? 'unknown-agent';
/** The site's cloud id: in the resolver's context, or in its installContext (ari:cloud:jira::site/<cloudId>). */
const cloudIdOf = (context: any): string | undefined =>
  (typeof context?.cloudId === 'string' && context.cloudId) || /site\/([0-9a-f-]+)$/i.exec(String(context?.installContext ?? ''))?.[1] || undefined;

/**
 * scheduledTrigger, weekly (20-dec): the personal data report Atlassian asks of every app that stores
 * personal data (privacy.ts). The log line has counts only.
 */
export async function privacyReport() {
  const r = await reportPersonalData(kvsPrivacyStorage(store), privacy.reportPersonalData, now());
  console.log(`payment-gate: personal data report: ${r.reported} account(s) reported, ${r.closed} closed, ${r.changed} record(s) changed, ${r.deleted} key(s) deleted`);
}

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
  const answer = await canPayTool(store, canPayInput(payload), agentAccount(context));
  // The trail (16-dec, forge/agent-trail.ts): a HOLD, or a BLOCK while the supplier's change is open, gets one
  // comment a day per agent on that change's issue. It never throws and waits at most 3 s; the answer stays as it is.
  await agentTrail(store, jira, canPayInput(payload), agentAccount(context), answer);
  return answer;
}
/**
 * Rovo action and rovo:mcp tool "pay-supplier" (21-dec): an AI agent's way to pay. The gate decides first, and
 * only a PAY becomes a payment-run issue for a person to release (forge/site.ts: paySupplier). A HOLD leaves the
 * same trail as can-pay on the supplier's open change.
 */
export async function paySupplierAction(payload: any, context: any) {
  const input = canPayInput(payload);
  const agentId = agentAccount(context);
  const { gateText, ...answer } = await paySupplier(store, jira, input, agentId);
  await agentTrail(store, jira, input, agentId, { ...answer, text: gateText });
  return answer;
}
export async function explainHoldAction(payload: any) {
  return explainHold(store, payload?.vendorId);
}
export async function listHeldAction(payload: any) {
  return listHeldTool(store, payload?.limit);
}

/** jira:workflowValidator: the payment run cannot be released while any line is not payable. */
export async function validateRunFn(payload: any, context: any) {
  const key: string | undefined = payload?.issue?.key;
  try {
    // The lines the app stored for this run, never the issue's own data (S1, 23-nov).
    return key ? await validateIssue(store, jira, key, accountOf(context, payload)) : { result: true };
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
// What the team already knows about the supplier (11-dec): read-only, time-boxed, asked after getView, so
// the gate's own view never waits for Jira's search or Teamwork Graph.
resolver.define('getContext', async ({ payload, context }: any) =>
  supplierContext(store, jira, graph, context?.extension?.issue?.key, accountOf(context), { cloudId: cloudIdOf(context), ask: payload?.ask === true }));
resolver.define('recordStep', async ({ payload, context }: any) =>
  recordStepFor(store, jira, context?.extension?.issue?.key, payload?.step as Step, accountOf(context), now(), payload?.actingAs));
resolver.define('whoAmI', async ({ context }: any) => ({ admin: await adminStatus(jira, accountOf(context)) }));
// Jira admins only (S2, 23-nov): checked here for the person calling, whatever the page shows.
resolver.define('setupDemo', async ({ context }: any) =>
  adminOnly(jira, accountOf(context), 'set up the demo', () => setupSite(store, jira, now(), confluence, accountOf(context))));
// Read-only, as the person: the tickets of the last 90 days that give a new account for a known supplier (14-dec).
resolver.define('lookBack', async () => lookBack(store, jira));
// "On this site" (14-dec, night): read-only; Confluence as the app, Teamwork Graph as the person.
const appIdOf = (): string | undefined => { try { return getAppContext().appAri.appId; } catch { return undefined; } };
resolver.define('siteCheck', async ({ payload, context }: any) => siteCheck({
  confluence: async () => {
    const r = await api.asApp().requestConfluence(route`/wiki/api/v2/spaces?limit=1`);
    return { ok: r.ok, status: r.status };
  },
  graph,
  appId: appIdOf(),
}, accountOf(context), { ask: payload?.ask === true }));
resolver.define('tryIt', async ({ context }: any) =>
  adminOnly(jira, accountOf(context), 'set up the demo', () => tryItSite(store, jira, now(), confluence, accountOf(context))));
resolver.define('listHeld', async () => ({ held: await listHeld(store), issues: await store.getDemoIssues() }));
resolver.define('importSuppliers', async ({ payload, context }: any) =>
  adminOnly(jira, accountOf(context), 'import suppliers', () => importSuppliersFor(store, jira, String(payload?.csv ?? '').slice(0, 200_000), accountOf(context), now())));
resolver.define('listSuppliers', async () => supplierChoices(store));
// The AI agents' daily limit (19-dec): anyone who can open the page reads it; only a Jira admin changes it.
resolver.define('getAgentLimit', async () => agentLimitView(store, now()));
resolver.define('setAgentLimit', async ({ payload, context }: any) =>
  adminOnly(jira, accountOf(context), "change the AI agents' daily limit", () => setAgentLimit(store, payload?.limit, accountOf(context), now())));
// "For your auditor" (19-dec): read-only and bank accounts stay masked, but it lists every supplier and
// everyone who acted on them, so only a Jira admin can show it (checked here, on the server).
resolver.define('auditTrail', async ({ context }: any) =>
  adminOnly(jira, accountOf(context), 'show the audit trail', () => auditTrail(store), AUDIT_WHY));
resolver.define('reportChange', async ({ payload, context }: any) => reportChange(store, jira, payload?.form, accountOf(context), now()));
// The issue panel of an ordinary ticket (an email to the service desk): this ticket becomes the request (8-dec).
resolver.define('reportFromIssue', async ({ payload, context }: any) =>
  reportFromIssue(store, jira, context?.extension?.issue?.key, payload?.form, accountOf(context), now()));
resolver.define('checkPaymentFile', async ({ payload, context }: any) => {
  const text = fileText(payload);
  const big = fileTooBig(text);
  return big ? { error: big } : checkPaymentFile(store, text, accountOf(context));
});
resolver.define('runFromFile', async ({ payload, context }: any) => {
  const text = fileText(payload);
  const big = fileTooBig(text);
  return big ? { ok: false, message: big } : runFromFile(store, jira, text, accountOf(context), now());
});
resolver.define('samplePaymentFile', async ({ payload }: any) => samplePaymentFile(payload?.format === 'csv' ? 'csv' : 'pain.001'));
resolver.define('sampleSupplierCsv', async () => sampleSupplierCsv());
// "Sign for the bank" (4-dec): two different people approve the file for the bank, the app signs it.
resolver.define('approveFile', async ({ payload, context }: any) => approveFile(store, fileText(payload), accountOf(context), now()));
resolver.define('approveRelease', async ({ payload, context }: any) =>
  approveRelease(store, String(payload?.id ?? ''), accountOf(context), now(), payload?.actingAs ? String(payload.actingAs) : undefined));
resolver.define('listReleases', async ({ context }: any) => releasesPage(store, accountOf(context)));
resolver.define('verifyFile', async ({ payload, context }: any) => {
  const text = fileText(payload);
  const big = fileTooBig(text);
  return big ? { verdict: 'TOO_BIG', message: big } : verifyFile(store, text, accountOf(context));
});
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
  } else if (action === 'privacy') {
    body = await reportPersonalData(kvsPrivacyStorage(store), privacy.reportPersonalData, now());
  } else if (action === 'migrate') {
    body = await moveOldIssues();
  } else if (action === 'admin') {
    // S2 probe: can the app tell whether an account is a Jira admin with the scopes it already has?
    const res = await api.asApp().requestJira(route`/rest/api/3/permissions/check`, {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: q('accountId') ?? '', globalPermissions: ['ADMINISTER'] }),
    });
    body = { status: res.status, body: (await res.text()).slice(0, 600) };
  }
  // pay=1 (21-dec): pay-supplier as an agent would call it; a PAY makes a real payment-run issue on the dev site.
  else if (action === 'pay') {
    const vendorId = q('vendorId') ?? 'V-BLUE';
    const rec = await store.getVendor(vendorId);
    const { gateText: _g, ...answer } = await paySupplier(store, jira, { vendorId, iban: q('iban') ?? rec?.vendor.verifiedIban ?? '', amount: q('amount') ?? 100, invoice: q('invoice') ?? undefined }, 'dev-check-agent');
    body = answer;
  }
  else if (action === 'can-pay') {
    const vendorId = q('vendorId') ?? 'V-ACME';
    const rec = await store.getVendor(vendorId);
    const input = { vendorId, iban: q('iban') ?? rec?.vendor.verifiedIban ?? '', amount: q('amount') ?? 100, invoice: q('invoice') ?? undefined };
    const answer = await canPayTool(store, input, 'dev-check-agent');
    body = answer;
    // trail=1 (16-dec): the agent trail as canPayAction runs it (agent-trail.ts), then the issue's last comment.
    const key = rec?.pending?.issueKey;
    if (q('trail') === '1' && key) {
      const t0 = Date.now();
      await agentTrail(store, jira, input, 'dev-check-agent', answer);
      const ms = Date.now() - t0;
      const res = await api.asApp().requestJira(route`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=1`);
      body = { answer, trail: { issueKey: key, ms, status: res.status, last: (await res.text()).slice(0, 2500) } };
    }
  } else {
    const issues = await store.getDemoIssues();
    const views: Record<string, unknown> = {};
    for (const [id, key] of Object.entries(issues)) views[`${id} ${key}`] = await issueView(store, jira, key, 'dev-check');
    body = { held: await listHeld(store), views };
  }
  return { statusCode: 200, headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(body, null, 2) };
}

/**
 * Developer's one-off on the dev site (23-nov): issues made before S1 still carry full IBANs. Each is
 * taken into app storage and masked; an open request keeps the copy the gate already had.
 */
async function moveOldIssues() {
  const res = await api.asApp().requestJira(route`/rest/api/3/search/jql?jql=${'project = PAY ORDER BY key ASC'}&fields=summary&maxResults=100`);
  if (!res.ok) return { error: `search failed (${res.status})` };
  const { issues } = (await res.json()) as { issues: { key: string }[] };
  const out: Record<string, string> = {};
  for (const { key } of issues) {
    const it = await appIssue(store, jira, key);
    if (it.kind === 'legacy-request') {
      const { loggedBy: _l, formToken: _f, ...req } = it.prop;
      const open = (await store.getVendor(String(req.vendorId)))?.pending;
      const mine = open?.issueKey === key ? open : undefined;
      const ok = await takeIn(store, jira, key, { kind: 'request', request: mine?.request ?? req, by: mine?.verification.requestedBy ?? 'before-23-nov' });
      out[key] = ok ? 'request masked' : 'request kept, mask failed';
    } else if (it.kind === 'legacy-run') {
      out[key] = (await takeIn(store, jira, key, { kind: 'run', lines: it.lines, by: 'before-23-nov' })) ? 'run masked' : 'run kept, mask failed';
    } else out[key] = it.kind;
  }
  return out;
}
