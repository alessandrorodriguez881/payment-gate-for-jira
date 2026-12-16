// The trail of an AI agent's ask on the Jira issue (16-dec). Until then only a PAY left a mark (it counts
// against the agent's daily mandate): an agent told HOLD, maybe one a fraud email had fooled into paying
// the new account, left nothing in Jira, so nobody saw that an agent had tried. Now, when `can-pay`
// answers HOLD, or BLOCK while the supplier has an open bank-detail change, the issue of that change gets
// one comment a day per agent (issue-notes.ts: agentAskNote): whom the agent acted for, what it asked,
// with the account masked, and the answer with its rule and what is still missing.
// The answer comes first and is never changed: the trail only reads it, never throws, and waits at most
// AGENT_TRAIL_MS for storage and Jira together (index.ts: canPayAction). Rovo and the MCP server call the
// same function (manifest.yml: can-pay-fn), so the comment says "an AI agent", never which one.
import type { PayDecision } from '../core/gate';
import { agentAmount, findVendor, invoiceRef, type CanPayInput } from './handlers';
import { agentAskNote } from './issue-notes';
import type { JiraPort } from './jira';
import type { Store } from './store';

/** At most this long for the supplier, the marker and Jira's comment together; can-pay then answers anyway. */
export const AGENT_TRAIL_MS = 3_000;

const STILL = 'Still missing: ';
const SYMBOLS: Record<string, string> = { '€': 'EUR', $: 'USD', '£': 'GBP' };
/**
 * A currency the agent wrote with the amount ("48,250.00 EUR", "€48,250"), as the gate's amount reader
 * takes it (core/payment-file.ts: parseAmount). can-pay has no currency field; two different ones name none.
 */
function currencyOf(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.replace(/[\s']/g, '');
  const ends = [/^(EUR|USD|GBP|CHF|€|\$|£)/i.exec(s)?.[1], /(EUR|USD|GBP|CHF|€|\$|£)$/i.exec(s)?.[1]];
  const found = new Set(ends.flatMap((c) => (c ? [SYMBOLS[c] ?? c.toUpperCase()] : [])));
  return found.size === 1 ? [...found][0] : undefined;
}

/**
 * After `can-pay` answered: one comment on the issue of the supplier's open bank-detail change, when the
 * answer is HOLD, or BLOCK while that change is open (an account rejected as fraud before, say), and only
 * the first time today for this agent and issue (store.markAgentTrail). The marker is taken before the
 * comment, so a comment Jira refuses is not tried again that day: an agent asking in a loop never makes
 * every answer wait for a failing Jira. Never PAY or ESCALATE, and nothing without an open change.
 */
export async function agentTrail(
  store: Store, jira: JiraPort, input: CanPayInput, agentId: string, answer: PayDecision & { text: string },
  now = new Date().toISOString(), ms = AGENT_TRAIL_MS,
): Promise<void> {
  let where = 'can-pay';
  const failed = (e: unknown) => console.log(`payment-gate: ${where}: agent trail failed (${String(e).slice(0, 120)})`);
  try {
    if (answer.decision !== 'HOLD' && answer.decision !== 'BLOCK') return;
    const decision = answer.decision;
    // "HOLD for Acme Supplies…": the answer is about a supplier (one nobody matched gets "BLOCK. No supplier…").
    if (!jira.addComment || !answer.text.startsWith(`${decision} for `)) return;
    const work = (async () => {
      try {
        // The supplier can-pay decided about: the same lookup, on the same storage.
        const { rec } = await findVendor(store, input.vendorId);
        const open = rec?.pending?.status.state === 'ON_HOLD' ? rec.pending : undefined;
        if (!rec || !open || !answer.text.startsWith(`${decision} for ${rec.vendor.name}`)) return;
        where = open.issueKey;
        if (!(await store.markAgentTrail(agentId, open.issueKey, now.slice(0, 10)))) return;
        const amount = agentAmount(input.amount);
        const shown = Number.isFinite(amount) && Math.abs(amount) < 1e15;
        await jira.addComment!(open.issueKey, agentAskNote({
          supplier: rec.vendor.name, decision, rule: answer.rule, agentId,
          reason: answer.reasons.find((r) => !r.startsWith(STILL)),
          missing: answer.reasons.flatMap((r) => (r.startsWith(STILL) ? [r.slice(STILL.length).replace(/\.$/, '')] : [])),
          account: answer.account || undefined,
          amount: shown ? amount : undefined, currency: shown ? currencyOf(input.amount) : undefined,
          invoice: invoiceRef(input.invoice) || undefined,
        }));
      } catch (e) {
        failed(e);
      }
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), ms); });
    try {
      if ((await Promise.race([work.then(() => 'done' as const), late])) === 'late') {
        console.log(`payment-gate: ${where}: agent trail: no answer in ${ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`}, can-pay answered without it`);
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    failed(e);
  }
}
