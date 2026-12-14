// "Look back: the last 90 days" (14-dec): the tickets created in the last 90 days that give a new account
// for a known supplier, and whether anyone logged them in the gate. On the day the app is installed, it
// shows whether a bank-detail change already went by without a check.
//  - Read-only, and as the person who asks: Jira returns only the issues they may see. Nothing is written.
//  - No account is sent to Jira: the search asks for recent issues only, and the app reads their text on
//    its side, with the same reader the ticket path uses. Accounts are shown masked.
//  - Bounded: the newest 100 issues of the last 90 days; the page says so when there were more.
import { maskIban, normalizeIban } from '../core/iban';
import { draftFromText } from '../core/request-draft';
import { maskAccounts } from './supplier-context';
import { STATUS_PROP, type IssueStatus } from './issue-notes';
import type { JiraPort } from './jira';
import type { Store, VendorRecord } from './store';

export const LOOK_BACK_JQL = 'created >= -90d ORDER BY created DESC';
export const LOOK_BACK_MAX = 100;

export type LookBackState = 'NOT_LOGGED' | 'ON_HOLD' | 'EARLIER' | 'HANDLED';
export interface LookBackRow { key: string; title: string; supplier: string; account: string; state: LookBackState; note: string; url: string }
export type LookBackResult =
  | { ok: true; checked: number; capped: boolean; rows: LookBackRow[] }
  | { ok: false; message: string };

const ORDER: Record<LookBackState, number> = { NOT_LOGGED: 0, ON_HOLD: 1, EARLIER: 2, HANDLED: 3 };
const BATCH = 10;   // the issue reads for the rows the app's own records do not know, ten at a time
const mentions = (text: string, key: string) => new RegExp(`(^|[^A-Z0-9-])${key.replace(/[-]/g, '\\-')}($|[^0-9])`).test(text);

function stateOf(rec: VendorRecord, key: string, accounts: string[]): { state: LookBackState; note: string } {
  const p = rec.pending;
  if (p?.issueKey === key) {
    return p.status.state === 'ON_HOLD'
      ? { state: 'ON_HOLD', note: 'Payments wait until separate people verify the change.' }
      : { state: 'HANDLED', note: 'Logged in the gate.' };
  }
  if (accounts.some((a) => rec.rejectedIbans.map(normalizeIban).includes(a))) return { state: 'HANDLED', note: 'The account was rejected in the gate.' };
  if (rec.applied?.includes(key) || rec.history.some((h) => mentions(h.event, key))) return { state: 'HANDLED', note: 'Logged in the gate.' };
  return { state: 'NOT_LOGGED', note: 'Nobody logged it in the gate: check that no payment went to this account.' };
}

/** The tickets of the last 90 days that give a new account for a known supplier, the ones nobody logged first. */
export async function lookBack(store: Store, jira: JiraPort): Promise<LookBackResult> {
  if (!jira.searchIssues) return { ok: false, message: 'Jira search is not available here.' };
  let hits;
  try {
    hits = await jira.searchIssues(LOOK_BACK_JQL, LOOK_BACK_MAX + 1);   // one more: were there more than 100?
  } catch (e) {
    if ((e as { name?: unknown } | undefined)?.name === 'NEEDS_AUTHENTICATION_ERR') throw e;   // Forge asks the person for consent
    return { ok: false, message: `Jira did not answer the search (${String(e).slice(0, 120)}). Try again in a minute.` };
  }
  const capped = hits.length > LOOK_BACK_MAX;
  hits = hits.slice(0, LOOK_BACK_MAX);
  const recs = await store.listVendors();
  const vendors = recs.map((r) => r.vendor);
  const rows: LookBackRow[] = [];
  for (const h of hits) {
    const draft = draftFromText(h.text ?? h.summary ?? '', vendors);
    const accounts = draft.newIban ? [draft.newIban] : draft.otherIbans ?? [];
    const rec = draft.vendorId ? recs.find((r) => r.vendor.id === draft.vendorId) : undefined;
    if (!rec || !accounts.length) continue;
    const { state, note } = stateOf(rec, h.key, accounts.map(normalizeIban));
    rows.push({
      key: h.key, title: maskAccounts(`${h.key} ${h.summary ?? ''}`.trim()), supplier: rec.vendor.name, state, note, url: `/browse/${encodeURIComponent(h.key)}`,
      account: accounts.length === 1 ? maskIban(accounts[0]) : `${accounts.length} new accounts`,
    });
  }
  // A ticket logged before a demo reset (which starts the app's records again) still carries the app's
  // status on the issue. Shown as "logged earlier", for display only: the gate itself never reads it.
  const unknown = rows.filter((x) => x.state === 'NOT_LOGGED');
  for (let i = 0; i < unknown.length; i += BATCH) {
    await Promise.all(unknown.slice(i, i + BATCH).map(async (row) => {
      let status: IssueStatus | undefined;
      try { status = await jira.getProperty<IssueStatus>(row.key, STATUS_PROP); } catch { status = undefined; }
      if (!status?.state) return;
      row.state = 'EARLIER';
      row.note = status.state === 'VERIFIED' ? 'The issue says the change was verified in the gate.'
        : status.state === 'REJECTED' ? 'The issue says the change was rejected in the gate.'
        : 'No longer on hold (another change was open, or the demo was reset). Log it again if it still matters.';
    }));
  }
  rows.sort((a, b) => ORDER[a.state] - ORDER[b.state]);
  return { ok: true, checked: hits.length, capped, rows };
}
