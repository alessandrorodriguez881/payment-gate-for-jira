// The AI agents' daily limit (19-dec; AI review of 19-dec, in an accounts-payable lead's role: "where does a real team
// set the agent's mandate?"). Until now only "Set up demo" wrote it (25,000), so on a site with real
// suppliers and no demo every agent payment was ESCALATE. A Jira admin sets it on the "Settings" tab; the
// admin check runs on the server, for the person Forge says is calling (adminOnly in index.ts). It is one
// limit for each Jira account an agent signs in with (policy §5.1), and every change is kept with who made it.
import { MandateBusy, type MandateChange, type Store } from './store';
import { UNKNOWN_AGENT } from './caller';

export const DEMO_AGENT_LIMIT = 25_000;
/** A daily limit above this is a typing slip, not a policy: the page says so instead of saving it. */
export const MAX_AGENT_LIMIT = 100_000_000;
export const LIMIT_FORMAT = 'Write the limit in digits, with a dot before the cents if there are any: 25000, 25,000 or 25000.50.';

const PLAIN = /^\d+(\.\d{1,2})?$/;
// Thousands in groups of three, split by commas or spaces (a space, a no-break space or a thin one).
const GROUPED = /^\d{1,3}([, \u00a0\u202f]\d{3})+(\.\d{1,2})?$/;
/**
 * What the admin typed: digits, with commas or spaces only between groups of three, and at most two
 * decimals after a dot. A decimal comma is refused, not read another way: "25.000" is not 25 and "25,5"
 * is not 255 (the fresh-eyes review of 19-dec found "25,5" saved as 255).
 */
export function readLimit(raw: unknown): { ok: true; limit: number } | { ok: false; message: string } {
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  const plain = PLAIN.test(text) ? text : GROUPED.test(text) ? text.replace(/[, \u00a0\u202f]/g, '') : undefined;
  if (plain === undefined) return { ok: false, message: LIMIT_FORMAT };
  const limit = Number(plain);
  if (!Number.isFinite(limit) || limit > MAX_AGENT_LIMIT) {
    return { ok: false, message: `A daily limit can be at most ${MAX_AGENT_LIMIT.toLocaleString('en-US')}.` };
  }
  return { ok: true, limit };
}

export type AgentLimitView = {
  limit: number;
  day: string;
  /** What the gate cleared today for each agent account, largest first. */
  today: { accountId: string; amount: number; known: boolean }[];
  changes: MandateChange[];
};

/** The Settings tab: read-only, for anyone who can open the app's page. */
export async function agentLimitView(store: Store, now: string): Promise<AgentLimitView> {
  const day = now.slice(0, 10);
  const used = await store.getMandateDay(day);
  return {
    limit: await store.getMandate('*'),
    day,
    today: Object.entries(used)
      .filter(([, amount]) => amount > 0)
      .map(([accountId, amount]) => ({ accountId, amount, known: accountId !== UNKNOWN_AGENT }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 20),
    changes: (await store.getMandateChanges()).slice(0, 5),
  };
}

/**
 * Saves a new limit. Run under the same lock as can-pay, so an agent's call sees the old limit or the new
 * one, never a change half made. What the gate cleared today still counts against the new limit.
 */
export async function setAgentLimit(store: Store, raw: unknown, by: string, now: string) {
  const read = readLimit(raw);
  if (!read.ok) return read;
  try {
    return await store.withMandateLock(async () => {
      const before = await store.getMandate('*');
      await store.putMandate('*', read.limit);
      if (before !== read.limit) await store.addMandateChange({ at: now, limit: read.limit, before, via: 'settings', by });
      return { ok: true as const, limit: read.limit, before };
    });
  } catch (e) {
    if (!(e instanceof MandateBusy)) throw e;
    return { ok: false as const, message: 'The gate is answering an AI agent right now. Save again in a few seconds.' };
  }
}

/**
 * "Set up demo" sets the demo's limit, and the change is kept like any other: under the same lock, so it
 * cannot interleave with a Save. If an agent call holds the gate too long, the demo is set up anyway.
 */
export async function setDemoLimit(store: Store, now: string) {
  const write = async () => {
    const before = await store.getMandate('*');
    await store.putMandate('*', DEMO_AGENT_LIMIT);
    if (before !== DEMO_AGENT_LIMIT) await store.addMandateChange({ at: now, limit: DEMO_AGENT_LIMIT, before, via: 'demo' });
  };
  try {
    await store.withMandateLock(write);
  } catch (e) {
    if (!(e instanceof MandateBusy)) throw e;
    await write();
  }
}
