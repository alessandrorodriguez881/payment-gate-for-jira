// The few Jira calls the app makes, behind a small port so the setup and the issue view run in
// local tests with a fake (test/site.test.ts). ForgeJira is the real one (asApp, REST v3).
import api, { route } from '@forge/api';
import type { Note } from './issue-notes';
import { adfText, commentBody, pickDoneTransition, type Transition } from './adf';

export interface ProjectRef { id: string; key: string; name: string; issueTypeId: string }

/** A Jira account as a search returns it: accountType "atlassian" is a person; "app" and "customer" are not. */
export interface JiraAccount { accountId: string; accountType?: string; active?: boolean }
/** One issue of a Jira search, with what the supplier context needs (11-dec). id is the numeric one. */
/** text: the summary and description as plain text, read so the app can see which accounts an issue names (14-dec). */
export interface IssueHit { id: string; key: string; summary: string; updated?: string; assignee?: JiraAccount; reporter?: JiraAccount; text?: string }

export interface JiraPort {
  /** The project the demo writes into: key PAY if it exists, else the first software/business project. */
  findProject(): Promise<ProjectRef | undefined>;
  /** assignee: an account id; if Jira will not assign that person in the project, the issue is made unassigned. */
  createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[]; assignee?: string }): Promise<string>;
  issueExists(issueKey: string): Promise<boolean>;
  getProperty<T>(issueKey: string, prop: string): Promise<T | undefined>;
  /** Replaces an issue property (used to swap a full request or run for its masked marker). */
  setProperty(issueKey: string, prop: string, value: unknown): Promise<void>;
  /**
   * Whether the person calling has Jira's "Administer Jira" global permission (S2, 23-nov). In Forge
   * Jira answers for the calling person only, so accountId must be the caller's.
   */
  isAdmin(accountId: string): Promise<boolean>;
  /**
   * Whether the person calling may create issues in that project (security review, 19-dec). The app
   * creates the issue itself, so it asks Jira first, as the person, and never creates one the person could
   * not. Optional, so the test fakes without it still work; ForgeJira has it.
   */
  canCreateIn?(projectKey: string): Promise<boolean>;
  // The trail on the issue (8-dec). Optional, so a port without them (the older test fakes) still works:
  /** A comment by the app. */
  addComment?(issueKey: string, note: Note): Promise<void>;
  /** Moves the issue to a status in the "done" category, if its workflow has such a transition. */
  closeIssue?(issueKey: string): Promise<boolean>;
  /** Whether the issue is in a "done" status ("Set up demo" makes a new issue instead of reusing it). */
  isClosed?(issueKey: string): Promise<boolean>;
  /** The summary and description as plain text (an ordinary ticket the panel can turn into a request). */
  getIssueText?(issueKey: string): Promise<string | undefined>;
  /**
   * The issues a JQL search finds, as the person looking (asUser), so they get only the issues they may
   * see in Jira. Read-only: the supplier context in the issue panel (11-dec, supplier-context.ts).
   */
  searchIssues?(jql: string, max: number): Promise<IssueHit[]>;
}

type RawAccount = { accountId?: string; accountType?: string; active?: boolean } | null | undefined;
const account = (a: RawAccount): JiraAccount | undefined =>
  a?.accountId ? { accountId: a.accountId, accountType: a.accountType, active: a.active } : undefined;

const doc = (paragraphs: string[]) => ({
  type: 'doc', version: 1,
  content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
});

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

export class ForgeJira implements JiraPort {
  async findProject(): Promise<ProjectRef | undefined> {
    const res = await api.asApp().requestJira(route`/rest/api/3/project/search?maxResults=50&expand=issueTypes`);
    if (!res.ok) throw new Error(`Jira project search failed (${res.status}): ${await res.text()}`);
    const { values } = (await res.json()) as {
      values: { id: string; key: string; name: string; projectTypeKey: string; issueTypes?: { id: string; name: string; subtask: boolean }[] }[];
    };
    const ranked = [
      ...values.filter((p) => p.key === 'PAY'),
      ...values.filter((p) => p.key !== 'PAY' && (p.projectTypeKey === 'software' || p.projectTypeKey === 'business')),
      ...values.filter((p) => p.key !== 'PAY' && p.projectTypeKey !== 'software' && p.projectTypeKey !== 'business'),
    ];
    for (const p of ranked) {
      const types = (p.issueTypes ?? []).filter((t) => !t.subtask);
      const type = types.find((t) => t.name === 'Task') ?? types[0];
      if (type) return { id: p.id, key: p.key, name: p.name, issueTypeId: type.id };
    }
    return undefined;
  }

  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[]; assignee?: string }) {
    const post = (assignee?: string) => api.asApp().requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          project: { id: input.project.id }, issuetype: { id: input.project.issueTypeId }, summary: input.summary, description: doc(input.description),
          ...(assignee ? { assignee: { id: assignee } } : {}),
        },
        properties: input.properties,
      }),
    });
    let res = await post(input.assignee);
    // A person who cannot be assigned in this project (no "Assignable user" permission): unassigned, then.
    if (!res.ok && res.status === 400 && input.assignee) res = await post(undefined);
    if (!res.ok) throw new Error(`Jira issue creation failed (${res.status}): ${await res.text()}`);
    return ((await res.json()) as { key: string }).key;
  }

  async issueExists(issueKey: string) {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`);
    return res.ok;
  }

  async getProperty<T>(issueKey: string, prop: string): Promise<T | undefined> {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${prop}`);
    // Only "not found" means the issue has no such data. Any other failure (403, 429, 5xx) is an error,
    // so the workflow validator never reads it as "not a payment run" (fresh-eyes review, 21-nov).
    if (res.status === 404) return undefined;
    if (!res.ok) throw new Error(`Jira property read failed (${res.status})`);
    return ((await res.json()) as { value: T }).value;
  }

  async setProperty(issueKey: string, prop: string, value: unknown) {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${prop}`, {
      method: 'PUT', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    });
    if (!res.ok) throw new Error(`Jira property write failed (${res.status})`);
  }

  // Asked as the person (asUser): the app cannot ask about someone else (Jira refused the bulk
  // permission check as the app with 403 on the dev site, 23-nov). The first time, Forge asks the person
  // to "Allow access": the NEEDS_AUTHENTICATION_ERR it throws is passed on, so the page shows that prompt.
  async isAdmin(_accountId: string) {
    const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Jira permission check failed (${res.status})`);
    const body = (await res.json()) as { permissions?: Record<string, { havePermission?: boolean }> };
    return body.permissions?.ADMINISTER?.havePermission === true;
  }

  // The same call, as the person, for one project (19-dec): Jira's "Create work items" permission there.
  async canCreateIn(projectKey: string) {
    const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=CREATE_ISSUES`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Jira permission check failed (${res.status})`);
    const body = (await res.json()) as { permissions?: Record<string, { havePermission?: boolean }> };
    return body.permissions?.CREATE_ISSUES?.havePermission === true;
  }

  async addComment(issueKey: string, note: Note) {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(commentBody(note)),
    });
    if (!res.ok) throw new Error(`Jira comment failed (${res.status})`);
  }

  // "Done" if the workflow has it (adf.ts, pickDoneTransition). The workflow decides what is allowed:
  // with no such transition, the issue stays where it is and the comments tell the story.
  async closeIssue(issueKey: string) {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Jira transitions read failed (${res.status})`);
    const { transitions } = (await res.json()) as { transitions?: Transition[] };
    const pick = pickDoneTransition(transitions);
    if (!pick) return false;
    const go = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ transition: { id: pick.id } }),
    });
    if (!go.ok) throw new Error(`Jira transition failed (${go.status})`);
    return true;
  }

  async isClosed(issueKey: string) {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=status`);
    if (!res.ok) return false;
    const body = (await res.json()) as { fields?: { status?: { statusCategory?: { key?: string } } } };
    return body.fields?.status?.statusCategory?.key === 'done';
  }

  async getIssueText(issueKey: string) {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description`);
    if (!res.ok) return undefined;
    const body = (await res.json()) as { fields?: { summary?: string; description?: unknown } };
    const description = typeof body.fields?.description === 'string' ? body.fields.description : adfText(body.fields?.description);
    return `${body.fields?.summary ?? ''}\n${description}`.trim();
  }

  // As the person (asUser): the panel must not show issues they cannot open. The first time, Forge may
  // ask them to "Allow access"; the supplier context handles that (supplier-context.ts).
  async searchIssues(jql: string, max: number) {
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql?jql=${jql}&fields=summary,updated,assignee,reporter,description&maxResults=${max}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Jira search failed (${res.status})`);
    const body = (await res.json()) as { issues?: { id?: string | number; key?: string; fields?: { summary?: string; updated?: string; assignee?: RawAccount; reporter?: RawAccount; description?: unknown } }[] };
    return (body.issues ?? []).flatMap((i): IssueHit[] => (i.id !== undefined && i.key ? [{
      id: String(i.id), key: i.key, summary: i.fields?.summary ?? '', updated: i.fields?.updated,
      assignee: account(i.fields?.assignee), reporter: account(i.fields?.reporter),
      text: `${i.fields?.summary ?? ''}\n${typeof i.fields?.description === 'string' ? i.fields.description : adfText(i.fields?.description)}`.trim(),
    }] : []));
  }
}
