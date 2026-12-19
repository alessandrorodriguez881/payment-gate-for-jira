// What the team already knows about a supplier on hold (11-dec, Codegeist's "Build with context"): the
// people who work with it and the related work, from a Jira search plus Atlassian's Teamwork Graph.
//  - Read-only: it writes nothing and never changes a decision. The people are suggestions for the
//    colleague's confirmation; who may give it is still the gate's rule (the colleague list on file or,
//    with no list, anyone but the requester and the person who called back).
//  - Time-boxed and optional: on an error, a timeout, an empty answer or a missing scope, the panel
//    shows the colleague list on file, as before, and a quiet note.
//  - No bank data leaves the app: the Jira search gets the supplier's name without its legal form, the
//    graph gets IDs (ARIs) only, and a full IBAN in a title is shown masked, as everywhere in the app.
//  - Which accounts those issues name (14-dec): the app reads the issues the search returns and looks, on
//    its side, for the account on file and the requested one. It sends no account to Jira and shows them masked.
import { maskIban, normalizeIban } from '../core/iban';
import { coreName, ibansIn } from '../core/request-draft';
import { appIssue } from './site';
import { who, type Who } from './panel-model';
import type { IssueHit, JiraAccount, JiraPort } from './jira';
import type { GraphPage, TeamworkGraphPort } from './teamwork-graph';
import type { Store, VendorRecord } from './store';

/** The whole lookup, Jira and graph together. The gate's own view never waits for it. */
export const CONTEXT_TIME_BOX_MS = 4000;
const MAX_SEARCH = 25;      // from the Jira search, before the same title again is folded into one line
const MAX_ISSUES = 10;      // after that
const MAX_COMMENTED = 5;    // the newest issues, whose comments the graph reads
const MAX_PAGES = 3;        // pages whose contributors the graph reads
const MAX_PEOPLE = 5;
const MAX_RELATED = 6;

export interface ContextPerson {
  who: Who;           // a real account (UI Kit's User shows the name and avatar) or a demo persona by its role
  you?: true;         // the person looking
  reason: string;     // "assigned to 1 Luma issue, commented on 2 Luma issues"
  note?: string;      // why the gate would not take this person's confirmation: "logged this request"
}
export interface ContextItem { kind: 'issue' | 'page'; title: string; url: string; updated?: string }
export type SupplierContext =
  | { kind: 'none' }
  | { kind: 'context'; supplier: string; short: string; people: ContextPerson[]; hint?: string; accounts?: string; related: ContextItem[]; note?: string; needsConsent?: true };

type Role = 'assigned' | 'reported' | 'commented' | 'contributed';
/** What one person did around the supplier: how many issues or pages per role, and when last (ms). */
export type Activity = Record<Role, number> & { last?: number };

/**
 * What the Jira search looks for: the supplier's name without its legal form or the demo label ("Luma
 * Print S.r.l. (demo)" is "Luma Print", as when a ticket names it), letters and digits only, at most four
 * words. A word that looks like an account, a long number, a phone number or an email address is left
 * out, whatever the supplier's name holds.
 */
export function searchPhrase(name: string): string {
  const words = coreName(String(name ?? ''))
    .split(/\s+/)
    .filter((t) => t && !t.includes('@') && !t.startsWith('+') && !/^[A-Za-z]{2}\d{2}/.test(t) && (t.match(/\d/g) ?? []).length < 5 && !/^\d{3,}$/.test(t.replace(/\W/g, '')))
    .flatMap((t) => t.split(/[^\p{L}\p{N}]+/u))
    .filter(Boolean);
  while (words.length > 1 && words[words.length - 1].length === 1) words.pop();   // "S.r.l." left as "S r l"
  return words.slice(0, 4).join(' ').slice(0, 60).trim();
}

/** Issues whose text (summary, description, comments) names the supplier as a phrase, newest first. */
export const supplierJql = (phrase: string) => `text ~ "\\"${phrase}\\"" ORDER BY updated DESC`;

const fold = (s: string) => ` ${s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
/** Whether a title names the supplier: the same phrase, as whole words, ignoring case and accents. */
export const names = (title: string, phrase: string) => !!phrase && fold(title).includes(fold(phrase));

/** Any valid IBAN in a title, as written (with or without spaces), shown masked. */
export function maskAccounts(text: string): string {
  let out = text;
  for (const iban of ibansIn(text)) out = out.replace(new RegExp(iban.split('').join('[\\s\\u00a0.-]*'), 'gi'), maskIban(iban));
  return out;
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
function reasonFor(a: Activity, onList: boolean, short: string): string {
  return [
    a.assigned && `assigned to ${count(a.assigned, `${short} issue`)}`,
    a.reported && `reported ${count(a.reported, `${short} issue`)}`,
    a.commented && `commented on ${count(a.commented, `${short} issue`)}`,
    a.contributed && `contributed to ${count(a.contributed, `${short} page`)}`,
    onList && `on the colleague list for ${short}`,
  ].filter((p): p is string => typeof p === 'string').join(', ');
}

const WEIGHT: Record<Role, number> = { assigned: 3, commented: 2, contributed: 2, reported: 1 };
const NOTHING: Activity = { assigned: 0, reported: 0, commented: 0, contributed: 0 };

/**
 * The people to suggest, best first: a colleague on the list on file, then anyone the gate would take
 * the confirmation from, then the rest; within each, by what they did (an assignee counts most, a
 * reporter least) and how recently. The person looking is "you". Each says why. At most `limit`.
 */
export function rankPeople(activity: Map<string, Activity>, rec: VendorRecord, viewer: string, short: string, limit = MAX_PEOPLE): ContextPerson[] {
  const p = rec.pending;
  const ownerStepOpen = !!p?.requirements.ownerConfirmation && !p.verification.ownerConfirmation;
  const rows = [...new Set([...rec.owners, ...activity.keys()])].map((id) => {
    const a = activity.get(id) ?? NOTHING;
    const onList = rec.owners.includes(id);
    const note = id === p?.verification.requestedBy ? 'logged this request'
      : id === p?.verification.callback?.by ? 'did the call-back'
      : ownerStepOpen && rec.owners.length > 0 && !onList ? 'not on the colleague list' : undefined;
    const group = onList && !note ? 0 : !note ? 1 : 2;
    const score = (Object.keys(WEIGHT) as Role[]).reduce((s, r) => s + WEIGHT[r] * a[r], 0);
    return { id, a, onList, note, group, score };
  });
  rows.sort((x, y) => x.group - y.group || y.score - x.score || (y.a.last ?? 0) - (x.a.last ?? 0) || x.id.localeCompare(y.id));
  return rows.slice(0, limit).map(({ id, a, onList, note }) => ({
    who: who(id), ...(id === viewer ? { you: true as const } : {}), reason: reasonFor(a, onList, short), ...(note ? { note } : {}),
  }));
}

type Outcome<T> = { ok: true; value: T } | { ok: false; why: 'skipped' | 'timeout' | 'error'; error?: unknown };
const skipped = <T>(): Outcome<T> => ({ ok: false, why: 'skipped' });

/** One call within the time left. It never throws; an answer or an error that comes too late is dropped. */
async function within<T>(call: () => Promise<T>, deadline: number): Promise<Outcome<T>> {
  const left = deadline - Date.now();
  if (left <= 0) return { ok: false, why: 'timeout' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = Promise.resolve().then(call).then(
    (value): Outcome<T> => ({ ok: true, value }),
    (error): Outcome<T> => ({ ok: false, why: 'error', error }),
  );
  const late = new Promise<Outcome<T>>((resolve) => { timer = setTimeout(() => resolve({ ok: false, why: 'timeout' }), left); });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Forge's "Allow access" request (asUser before the person allowed the app to act for them). */
const consentOf = (o: Outcome<unknown>) =>
  !o.ok && (o.error as { name?: unknown } | undefined)?.name === 'NEEDS_AUTHENTICATION_ERR' ? o.error : undefined;

const time = (at?: string) => { const t = at ? Date.parse(at) : Number.NaN; return Number.isFinite(t) ? t : 0; };
const pageAri = (id: string, cloudId?: string) => (id.startsWith('ari:') ? id : cloudId && /^\d+$/.test(id) ? `ari:cloud:confluence:${cloudId}:page/${id}` : undefined);
const pageUrl = (p: GraphPage) => {
  if (p.url && /^https:\/\/[^\s"<>]+$/.test(p.url)) return p.url;
  const id = /page\/(\d+)$/.exec(p.id)?.[1];
  return id ? `/wiki/pages/viewpage.action?pageId=${id}` : '/wiki';
};

type Hit = IssueHit & { more?: number };
const titleKey = (s?: string) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** The search comes newest first: the first issue with a title stays, and counts the others with that title. */
function foldRepeats(hits: IssueHit[]): Hit[] {
  const out: Hit[] = [];
  const byTitle = new Map<string, Hit>();
  for (const h of hits) {
    const title = titleKey(h.summary);
    const first = title ? byTitle.get(title) : undefined;
    if (first) { first.more = (first.more ?? 0) + 1; continue; }
    const kept: Hit = { ...h };
    if (title) byTitle.set(title, kept);
    out.push(kept);
  }
  return out;
}

const keysText = (keys: string[]) => (keys.length <= 3 ? keys.join(', ').replace(/, ([^,]*)$/, ' and $1') : `${keys.slice(0, 3).join(', ')} and ${keys.length - 3} more`);

/**
 * Where the account on file and the requested one appear in the earlier issues that name the supplier
 * (14-dec, "context that decides"): an invoice that gave the account on file, and no earlier issue that
 * gave the new one, say more than a list of titles. Undefined when no issue names either account. The
 * accounts are found by the app in the text the search returned, and shown masked.
 */
export function accountsLine(hits: IssueHit[], onFile: string, requested: string, short: string, capped = false): string | undefined {
  // Shown under "Accounts in earlier <short> issues": the issues the supplier search returned, other than this request's.
  const want = { onFile: normalizeIban(onFile), requested: normalizeIban(requested) };
  const seen = { onFile: [] as string[], requested: [] as string[] };
  for (const h of hits) {
    const named = new Set(ibansIn(h.text ?? h.summary ?? ''));
    if (want.onFile && named.has(want.onFile)) seen.onFile.push(h.key);
    if (want.requested && want.requested !== want.onFile && named.has(want.requested)) seen.requested.push(h.key);
  }
  if (!seen.onFile.length && !seen.requested.length) return undefined;
  const where = (keys: string[]) => (keys.length ? `is in ${keysText(keys)}` : 'is in none');
  const scope = capped ? ` (the newest ${hits.length} that name ${short})` : '';
  return `The account on file (${maskIban(onFile)}) ${where(seen.onFile)}; the requested one (${maskIban(requested)}) ${where(seen.requested)}${scope}.`;
}

function relatedWork(issues: Hit[], pages: GraphPage[]): ContextItem[] {
  return [
    ...issues.map((i): ContextItem => ({ kind: 'issue', title: maskAccounts(`${i.key} ${i.summary}`.trim()) + (i.more ? ` (and ${i.more} more with this title)` : ''), url: `/browse/${encodeURIComponent(i.key)}`, updated: i.updated })),
    ...pages.map((p): ContextItem => ({ kind: 'page', title: maskAccounts(p.title), url: pageUrl(p), updated: p.updatedAt })),
  ].sort((a, b) => time(b.updated) - time(a.updated)).slice(0, MAX_RELATED);
}

function hintFor(rec: VendorRecord, people: ContextPerson[]): string | undefined {
  const p = rec.pending;
  if (!people.length || !p?.requirements.ownerConfirmation || p.verification.ownerConfirmation) return undefined;
  if (rec.owners.length) return 'Only someone on the colleague list on file can confirm the change.';
  // With no list, anyone but the requester and the caller may confirm: said only if one of them is shown.
  return people.some((x) => !x.note) ? 'Any of them can confirm the change here, except the requester and the person who called back.' : undefined;
}

export interface ContextOptions {
  /** The site's cloud id (from the resolver's context), for the issues' ARIs. Without it the graph reads no comments. */
  cloudId?: string;
  timeBoxMs?: number;
  /** The person pressed "Allow access": Forge's request for consent is passed on, so that Forge asks them. */
  ask?: boolean;
}

/**
 * The context the issue panel shows below the gate's steps, for the supplier whose change is open on
 * this issue; { kind: 'none' } for any other issue. Never throws for Jira or the graph (only, with
 * `ask`, Forge's request for consent).
 */
export async function supplierContext(
  store: Store, jira: JiraPort, graph: TeamworkGraphPort | undefined, issueKey: string, accountId: string, opts: ContextOptions = {},
): Promise<SupplierContext> {
  if (!issueKey) return { kind: 'none' };
  const it = await appIssue(store, jira, issueKey);
  const vendorId = it.kind === 'request' ? it.request.vendorId : it.kind === 'legacy-request' ? String(it.prop.vendorId) : undefined;
  const rec = vendorId ? await store.getVendor(vendorId) : undefined;
  if (!rec?.pending || rec.pending.status.state !== 'ON_HOLD') return { kind: 'none' };

  const deadline = Date.now() + (opts.timeBoxMs ?? CONTEXT_TIME_BOX_MS);
  const phrase = searchPhrase(rec.vendor.name);
  const first = phrase.split(' ')[0] ?? '';
  const short = first.length >= 3 ? first : phrase || rec.vendor.name;
  const viewerAri = who(accountId).accountId ? `ari:cloud:identity::user/${accountId}` : undefined;

  // 1. The issues that name the supplier (Jira, as the person) and that person's Confluence pages (graph), side by side.
  const [found, mine] = await Promise.all([
    phrase && jira.searchIssues ? within(() => jira.searchIssues!(supplierJql(phrase), MAX_SEARCH), deadline) : skipped<IssueHit[]>(),
    phrase && graph && viewerAri ? within(() => graph.pagesOf(viewerAri), deadline) : skipped<GraphPage[]>(),
  ]);
  // Issues with this request's own title are other copies of the same email, not what the team knows; any
  // other title found again (a monthly invoice) is one line, the newest, with how many more (14-dec).
  const ownTitle = found.ok ? titleKey(found.value.find((i) => i.key === issueKey)?.summary) : '';
  const issues = found.ok
    ? foldRepeats(found.value.filter((i) => i.key !== issueKey && !(ownTitle && titleKey(i.summary) === ownTitle))).slice(0, MAX_ISSUES)
    : [];
  const pages = mine.ok ? mine.value.filter((p) => names(p.title, phrase)).slice(0, MAX_PAGES) : [];
  const earlier = found.ok ? found.value.filter((i) => i.key !== issueKey && !(ownTitle && titleKey(i.summary) === ownTitle)) : [];
  const accounts = accountsLine(earlier, rec.vendor.verifiedIban, rec.pending.request.newIban, short, found.ok && found.value.length >= MAX_SEARCH);

  // 2. Who commented on the newest of those issues, and who wrote those pages (graph), side by side.
  const commented = opts.cloudId ? issues.slice(0, MAX_COMMENTED).map((i) => ({ key: i.key, ari: `ari:cloud:jira:${opts.cloudId}:issue/${i.id}` })) : [];
  const written = pages.flatMap((page) => { const ari = pageAri(page.id, opts.cloudId); return ari ? [{ page, ari }] : []; });
  const [comments, contributors] = await Promise.all([
    graph && commented.length ? within(() => graph.commentAuthors(commented.map((c) => c.ari)), deadline) : skipped<Record<string, string[]>>(),
    graph && written.length ? within(() => graph.pageContributors(written.map((w) => w.ari)), deadline) : skipped<Record<string, string[]>>(),
  ]);

  // Who did what. People only: Jira's accountType says when an account is an app or a service-desk
  // customer (maybe the fraudster who wrote the ticket), and such an account is left out of the graph's
  // answers too; so is a deactivated one. Anything that is not an Atlassian account id is ignored.
  const seen = new Map<string, { roles: Record<Role, Set<string>>; last: number }>();
  const notPeople = new Set<string>();
  const add = (id: string | undefined, role: Role, item: string, at?: string) => {
    if (!id || !who(id).accountId) return;
    const e = seen.get(id) ?? { roles: { assigned: new Set(), reported: new Set(), commented: new Set(), contributed: new Set() }, last: 0 };
    e.roles[role].add(item);
    e.last = Math.max(e.last, time(at));
    seen.set(id, e);
  };
  const person = (a?: JiraAccount) => {
    if (!a) return undefined;
    if ((a.accountType && a.accountType !== 'atlassian') || a.active === false) { notPeople.add(a.accountId); return undefined; }
    return a.accountId;
  };
  for (const i of issues) {
    add(person(i.assignee), 'assigned', i.key, i.updated);
    add(person(i.reporter), 'reported', i.key, i.updated);
  }
  const updated = new Map(issues.map((i) => [i.key, i.updated]));
  if (comments.ok) for (const c of commented) for (const id of comments.value[c.ari] ?? []) add(id, 'commented', c.key, updated.get(c.key));
  if (contributors.ok) for (const w of written) for (const id of contributors.value[w.ari] ?? []) add(id, 'contributed', w.page.id, w.page.updatedAt);
  for (const id of notPeople) seen.delete(id);

  const activity = new Map([...seen].map(([id, e]): [string, Activity] => [id, {
    assigned: e.roles.assigned.size, reported: e.roles.reported.size, commented: e.roles.commented.size, contributed: e.roles.contributed.size, last: e.last,
  }]));
  const fromGraph = pages.length > 0 || [...activity.values()].some((a) => a.commented > 0 || a.contributed > 0);

  const outcomes = [['Jira search', found], ['graph pages', mine], ['graph comments', comments], ['graph contributors', contributors]] as const;
  for (const [what, o] of outcomes) {
    if (!o.ok && o.why !== 'skipped') console.log(`payment-gate: ${issueKey}: context, ${what}: ${o.why}${o.error ? ` (${String(o.error).slice(0, 120)})` : ''}`);
  }
  const consent = outcomes.map(([, o]) => consentOf(o)).find((e) => e !== undefined);
  if (consent !== undefined && opts.ask) throw consent;

  const people = rankPeople(activity, rec, accountId, short);
  const note = fromGraph ? undefined
    : consent !== undefined ? `Teamwork Graph had nothing on ${short} yet: allow the app to look as you.`
    : `Teamwork Graph had nothing on ${short} yet: new issues and pages can take about 45 minutes to reach it.`;
  const hint = hintFor(rec, people);
  return {
    kind: 'context', supplier: rec.vendor.name, short, people, ...(hint ? { hint } : {}), ...(accounts ? { accounts } : {}), related: relatedWork(issues, pages),
    ...(note ? { note } : {}), ...(consent !== undefined ? { needsConsent: true as const } : {}),
  };
}
