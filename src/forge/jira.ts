// The few Jira calls the app makes, behind a small port so the setup and the issue view run in
// local tests with a fake (test/site.test.ts). ForgeJira is the real one (asApp, REST v3).
import api, { route } from '@forge/api';
import type { Note } from './issue-notes';
import { adfText } from './adf';

export interface ProjectRef { id: string; key: string; name: string; issueTypeId: string }

export interface JiraPort {
  /** The project the demo writes into: key PAY if it exists, else the first software/business project. */
  findProject(): Promise<ProjectRef | undefined>;
  createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[] }): Promise<string>;
  issueExists(issueKey: string): Promise<boolean>;
  getProperty<T>(issueKey: string, prop: string): Promise<T | undefined>;
  /** Replaces an issue property (used to swap a full request or run for its masked marker). */
  setProperty(issueKey: string, prop: string, value: unknown): Promise<void>;
  /**
   * Whether the person calling has Jira's "Administer Jira" global permission (S2, 23-nov). In Forge
   * Jira answers for the calling person only, so accountId must be the caller's.
   */
  isAdmin(accountId: string): Promise<boolean>;
  // The trail on the issue (8-dec). Optional, so a port without them (the older test fakes) still works:
  /** A comment by the app. */
  addComment?(issueKey: string, note: Note): Promise<void>;
  /** Moves the issue to a status in the "done" category, if its workflow has such a transition. */
  closeIssue?(issueKey: string): Promise<boolean>;
  /** Whether the issue is in a "done" status ("Set up demo" makes a new issue instead of reusing it). */
  isClosed?(issueKey: string): Promise<boolean>;
  /** The summary and description as plain text (an ordinary ticket the panel can turn into a request). */
  getIssueText?(issueKey: string): Promise<string | undefined>;
}

const doc = (paragraphs: string[]) => ({
  type: 'doc', version: 1,
  content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
});

// A note as Atlassian Document Format: text, and a person's account as a mention.
const noteDoc = (note: Note) => ({
  type: 'doc', version: 1,
  content: note.map((para) => ({
    type: 'paragraph',
    content: para.filter((p) => p !== '').map((p) => (typeof p === 'string' ? { type: 'text', text: p } : { type: 'mention', attrs: { id: p.mention } })),
  })),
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

  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[] }) {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: { project: { id: input.project.id }, issuetype: { id: input.project.issueTypeId }, summary: input.summary, description: doc(input.description) },
        properties: input.properties,
      }),
    });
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

  async addComment(issueKey: string, note: Note) {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ body: noteDoc(note) }),
    });
    if (!res.ok) throw new Error(`Jira comment failed (${res.status})`);
  }

  // The first transition into a "done" status, "Done" if there is one. The workflow decides what is
  // allowed: with no such transition, the issue stays where it is and the comments tell the story.
  async closeIssue(issueKey: string) {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Jira transitions read failed (${res.status})`);
    const { transitions } = (await res.json()) as { transitions?: { id: string; name: string; to?: { statusCategory?: { key?: string } } }[] };
    const done = (transitions ?? []).filter((t) => t.to?.statusCategory?.key === 'done');
    const pick = done.find((t) => /^done$/i.test(t.name)) ?? done[0];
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
}
