// The browser page (web/): Jira, as the page has it. Issues, their properties and the app's comments live in
// memory; the app's own site code (src/forge/site.ts) runs on this port as it runs on Jira through ForgeJira.
// You own the page, so you are its Jira admin. There is no search: the panel's "what the team knows" needs
// Jira and Teamwork Graph, and the page does without it.
import type { JiraPort, ProjectRef } from '../src/forge/jira';
import type { Note } from '../src/forge/issue-notes';

export interface PageIssue { key: string; summary: string; description: string[]; props: Record<string, unknown>; comments: Note[]; done: boolean }

export class PageJira implements JiraPort {
  issues = new Map<string, PageIssue>();
  project: ProjectRef = { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' };

  async findProject() { return this.project; }
  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[] }) {
    const key = `${input.project.key}-${this.issues.size + 1}`;
    const props = Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)]));
    this.issues.set(key, { key, summary: input.summary, description: [...input.description], props, comments: [], done: false });
    return key;
  }
  async issueExists(key: string) { return this.issues.has(key); }
  async getProperty<T>(key: string, prop: string) {
    const value = this.issues.get(key)?.props[prop];
    return value === undefined ? undefined : (structuredClone(value) as T);
  }
  async setProperty(key: string, prop: string, value: unknown) {
    const issue = this.issues.get(key);
    if (!issue) throw new Error(`Issue ${key} does not exist`);
    issue.props[prop] = structuredClone(value);
  }
  async isAdmin() { return true; }
  async addComment(key: string, note: Note) { this.issues.get(key)?.comments.push(structuredClone(note)); }
  async closeIssue(key: string) {
    const issue = this.issues.get(key);
    if (issue) issue.done = true;
    return !!issue;
  }
  async isClosed(key: string) { return this.issues.get(key)?.done === true; }
  async getIssueText(key: string) {
    const issue = this.issues.get(key);
    return issue ? [issue.summary, ...issue.description].join('\n') : undefined;
  }
}

/** A comment as text: a mention of a person shows as @their id. */
export const noteText = (note: Note) => note.map((p) => p.map((x) => (typeof x === 'string' ? x : `@${x.mention}`)).join('')).join('\n');
