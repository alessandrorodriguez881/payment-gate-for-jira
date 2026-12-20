// Personal data reporting (20-dec). The app keeps Atlassian account ids in its own storage: who logged a
// request or made a run, who recorded each step or approved a file, the colleagues who work with a
// supplier, the AI agents' accounts with their limits and daily totals, and who changed the agents' daily
// limit. Atlassian asks every app that stores personal data to report those ids (by default once every
// 7 days) and to erase the data of a closed account:
// https://developer.atlassian.com/platform/forge/user-privacy-guidelines/
// The app keeps no profile data (names and avatars come from Jira each time a page opens), so an
// "updated" account needs nothing here. Supplier contact details are the customer's own records
// (PRIVACY.md): Atlassian's report knows Atlassian accounts only.
//
// A closed account is replaced, wherever the app stored it, by "closed-account-" and 8 random hex digits:
// the same one throughout a run, so two different people stay two, and nothing points back to the account.
// A key named after the account (an agent's own limit, the agent trail's daily marker) is deleted. A signed
// file's statement names its approvers, so once an approver's account is erased the file no longer
// verifies: "Verify just before upload" refuses it and the file must be approved again (it fails closed).
import { randomBytes } from 'node:crypto';

export type Entry = { key: string; value: unknown };
export type ReportedAccount = { accountId: string; updatedAt: string };
export type AccountUpdate = { accountId: string; status: 'updated' | 'closed' };
/** Atlassian's report (privacy.reportPersonalData in @forge/api): which of these accounts changed or closed. */
export type ReportAccounts = (accounts: ReportedAccount[]) => Promise<AccountUpdate[]>;

/** What the report needs from the app's storage. */
export interface PrivacyStorage {
  /** Every key the app keeps, with its value. Secret storage is not listed: it holds the signing key only. */
  list(): Promise<Entry[]>;
  /** Reads the key again, applies fn and writes the result back if it changed; false if nothing changed. */
  rewrite(key: string, fn: (value: unknown) => unknown): Promise<boolean>;
  delete(key: string): Promise<void>;
}

export type PrivacyResult = { reported: number; closed: number; changed: number; deleted: number };

// Atlassian account ids as the app stores them (panel-model.ts, ACCOUNT_ID): a number, a colon and a UUID
// (557058:…, 712020:…), or 24 lowercase hex digits. Not inside a longer word, so a SHA-256 or an IBAN
// never matches.
const ACCOUNT_IDS = /(?<![0-9A-Za-z])(?:\d+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24})(?![0-9A-Za-z-])/g;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** The account ids in a key and its value, each once. 24 digits and no letter is a number, not an account. */
export function accountIdsIn(e: Entry): string[] {
  const found = `${e.key}\n${JSON.stringify(e.value) ?? ''}`.match(ACCOUNT_IDS) ?? [];
  return [...new Set(found)].filter((id) => id.includes(':') || /[a-f]/.test(id));
}

/** The newest time ("at") inside a stored value, if it has one. */
function newestAt(value: unknown): string | undefined {
  let best: string | undefined;
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') {
      for (const [k, y] of Object.entries(x)) {
        if (k === 'at' && typeof y === 'string' && ISO_TIME.test(y)) { if (!best || y > best) best = y; }
        else walk(y);
      }
    }
  };
  walk(value);
  return best;
}

/**
 * Each account id the app keeps, once, with Atlassian's updatedAt: the newest time of the records that hold
 * it, the moment the app last stored that person's id; the report's own time if none of them has a time.
 */
export function accountsToReport(entries: Entry[], now: string): ReportedAccount[] {
  const seen = new Set<string>();
  const latest = new Map<string, string>();
  for (const e of entries) {
    const ids = accountIdsIn(e);
    if (!ids.length) continue;
    const at = newestAt(e.value);
    for (const id of ids) {
      seen.add(id);
      if (at && (latest.get(id) ?? '') < at) latest.set(id, at);
    }
  }
  return [...seen].sort((a, b) => a.localeCompare(b)).map((accountId) => ({ accountId, updatedAt: latest.get(accountId) ?? now }));
}

/** The value with every closed account replaced by its placeholder; other ids and text stay as they were. */
export function withoutAccounts(value: unknown, placeholders: Map<string, string>): unknown {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value).replace(ACCOUNT_IDS, (id) => placeholders.get(id) ?? id));
}

export const closedPlaceholder = (): string => `closed-account-${randomBytes(4).toString('hex')}`;

/**
 * The weekly report: lists what the app keeps, reports its account ids to Atlassian, and erases the
 * closed ones. Returns counts only, never an account id, so the log line holds no personal data.
 */
export async function reportPersonalData(
  storage: PrivacyStorage, report: ReportAccounts, now: string, placeholder: () => string = closedPlaceholder,
): Promise<PrivacyResult> {
  const entries = await storage.list();
  const accounts = accountsToReport(entries, now);
  const updates = accounts.length ? await report(accounts) : [];
  const asked = new Set(accounts.map((a) => a.accountId));
  const placeholders = new Map<string, string>();
  for (const u of updates) if (u.status === 'closed' && asked.has(u.accountId) && !placeholders.has(u.accountId)) placeholders.set(u.accountId, placeholder());
  let changed = 0;
  let deleted = 0;
  if (placeholders.size) {
    for (const e of entries) {
      const ids = accountIdsIn(e).filter((id) => placeholders.has(id));
      if (!ids.length) continue;
      if (ids.some((id) => e.key.includes(id))) { await storage.delete(e.key); deleted++; continue; }
      if (await storage.rewrite(e.key, (v) => withoutAccounts(v, placeholders))) changed++;
    }
  }
  return { reported: accounts.length, closed: placeholders.size, changed, deleted };
}
