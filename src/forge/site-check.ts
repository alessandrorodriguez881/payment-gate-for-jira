// "On this site" (14-dec, night). The AI review: a judge's site may not show the bonus parts (no Rovo, no
// Confluence, a Teamwork Graph still empty), and the judge would not know why. This says, for this site,
// what each extra adds and whether the site has it: Confluence as the app, Teamwork Graph as the person
// (only what they may see). Rovo is checked in the page, with Forge's bridge. Read-only: it changes
// nothing, and the gate itself needs Jira alone.
import type { TeamworkGraphPort } from './teamwork-graph';
import { who } from './panel-model';

export type CheckState = 'yes' | 'not-yet' | 'no' | 'consent';
export interface SiteCheck { part: 'confluence' | 'graph'; state: CheckState; text: string }
export interface SiteCheckResult { ok: true; checks: SiteCheck[]; mcp?: string }

export interface SiteCheckPorts {
  /** Confluence's space list, one space, as the app: whether it answered, and its HTTP status. */
  confluence: () => Promise<{ ok: boolean; status: number }>;
  graph?: TeamworkGraphPort;
  /** The app's id (Forge's app context), for the MCP address. */
  appId?: string;
}

export const SITE_CHECK_TIME_BOX_MS = 6000;
const isConsent = (e: unknown) => (e as { name?: unknown } | undefined)?.name === 'NEEDS_AUTHENTICATION_ERR';
const short = (e: unknown) => String((e as { message?: unknown } | undefined)?.message ?? e).replace(/\s+/g, ' ').slice(0, 100);

async function timed<T>(call: () => Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`}`)), ms); });
  try {
    return await Promise.race([Promise.resolve().then(call), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function confluenceCheck(ports: SiteCheckPorts, ms: number): Promise<SiteCheck> {
  try {
    const r = await timed(ports.confluence, ms);
    if (r.ok) return { part: 'confluence', state: 'yes', text: '"Try it" writes the policy (AP-POL-07) to a Confluence page, and every warning links to its section.' };
    return { part: 'confluence', state: 'no', text: `The app cannot reach Confluence here (status ${r.status}: no Confluence on this site, or the app is not installed in it). The policy stays in the app, and the warnings show their rule numbers without links.` };
  } catch (e) {
    return { part: 'confluence', state: 'no', text: `The app cannot reach Confluence here (${short(e)}). The policy stays in the app, and the warnings show their rule numbers without links.` };
  }
}

const GRAPH_NOT_YET = 'It answered, as you, but knows no Confluence pages of yours yet: a new site takes 40-50 minutes to fill it, and a site without Confluence has none. Until then the issue panel shows what the Jira search finds.';

async function graphCheck(ports: SiteCheckPorts, accountId: string, ms: number, ask: boolean): Promise<SiteCheck> {
  const ari = who(accountId).accountId ? `ari:cloud:identity::user/${accountId}` : undefined;
  if (!ports.graph || !ari) return { part: 'graph', state: 'no', text: 'Not checked: it is asked as a person, and this call has none.' };
  try {
    const pages = await timed(() => ports.graph!.pagesOf(ari), ms);
    const n = pages.length;
    if (n > 0) {
      return { part: 'graph', state: 'yes', text: `It answered, as you: it knows ${n === 25 ? '25 or more' : n} Confluence page${n === 1 ? '' : 's'} of yours. In the issue panel it adds who commented on the supplier's earlier issues and the pages about it.` };
    }
    return { part: 'graph', state: 'not-yet', text: GRAPH_NOT_YET };
  } catch (e) {
    if (isConsent(e)) {
      if (ask) throw e; // Forge asks the person once
      return { part: 'graph', state: 'consent', text: 'The app needs your permission to read Teamwork Graph as you (Forge asks once).' };
    }
    // It answered (HTTP 200) with an empty result and no error (teamwork-graph.ts then throws "…: status 200"):
    // nothing for this person yet, as on a new site. Not a failure (fresh-eyes review, 14-dec, night).
    if (/: status 200$/.test(String((e as { message?: unknown } | undefined)?.message ?? ''))) return { part: 'graph', state: 'not-yet', text: GRAPH_NOT_YET };
    return { part: 'graph', state: 'no', text: `It did not answer (${short(e)}). The issue panel then shows what the Jira search finds.` };
  }
}

/** What this site adds to the gate. Never throws, except Forge's request for consent when `ask` is set. */
export async function siteCheck(ports: SiteCheckPorts, accountId: string, opts: { ask?: boolean; timeBoxMs?: number } = {}): Promise<SiteCheckResult> {
  const ms = opts.timeBoxMs ?? SITE_CHECK_TIME_BOX_MS;
  const [confluence, graph] = await Promise.all([confluenceCheck(ports, ms), graphCheck(ports, accountId, ms, opts.ask === true)]);
  const mcp = ports.appId && /^[0-9a-f-]{36}$/.test(ports.appId)
    ? `claude mcp add --transport http payment-gate https://mcp.atlassian.com/forge/${ports.appId}`
    : undefined;
  return { ok: true, checks: [confluence, graph], ...(mcp ? { mcp } : {}) };
}
