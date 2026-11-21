// The few Jira calls the app makes, behind a small port so the setup and the issue view run in
// local tests with a fake (test/site.test.ts). ForgeJira is the real one (asApp, REST v3).
import api, { route } from '@forge/api';

export interface ProjectRef { id: string; key: string; name: string; issueTypeId: string }

export interface JiraPort {
  /** The project the demo writes into: key PAY if it exists, else the first software/business project. */
  findProject(): Promise<ProjectRef | undefined>;
  createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[] }): Promise<string>;
  issueExists(issueKey: string): Promise<boolean>;
  getProperty<T>(issueKey: string, prop: string): Promise<T | undefined>;
}

const doc = (paragraphs: string[]) => ({
  type: 'doc', version: 1,
  content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
});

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
}
