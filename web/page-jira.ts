// The browser page (web/): Jira, as the page has it. Issues, their properties and the app's comments live in
// memory; the app's own site code (src/forge/site.ts) runs on this port as it runs on Jira through ForgeJira.
// You own the page, so you are its Jira admin. The search (18-dec) is the one the panel's "What the team
// knows" makes (src/forge/supplier-context.ts): the issues whose text names the supplier, newest first.
import type { IssueHit, JiraPort, ProjectRef } from '../src/forge/jira';
import type { Note } from '../src/forge/issue-notes';

export interface PageIssue {
  key: string; summary: string; description: string[]; props: Record<string, unknown>; comments: Note[]; done: boolean;
  assignee?: string; updated: string;
}

/** Lower case, without accents, as a text search compares words. */
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const numberOf = (key: string) => Number(/-(\d+)$/.exec(key)?.[1] ?? 0);

export class PageJira implements JiraPort {
  issues = new Map<string, PageIssue>();
  project: ProjectRef = { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' };
  /** When an issue was made: now, or a fixed time in the tests. */
  private readonly clock: () => string;
  constructor(clock: () => string = () => new Date().toISOString()) { this.clock = clock; }

  async findProject() { return this.project; }
  async createIssue(input: { project: ProjectRef; summary: string; description: string[]; properties: { key: string; value: unknown }[]; assignee?: string }) {
    const key = `${input.project.key}-${this.issues.size + 1}`;
    const props = Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)]));
    this.issues.set(key, {
      key, summary: input.summary, description: [...input.description], props, comments: [], done: false,
      ...(input.assignee ? { assignee: input.assignee } : {}), updated: this.clock(),
    });
    return key;
  }
  /** Jira's numeric id of an issue, as the graph's ARIs carry it (PAY-3 is 10003). */
  idOf(key: string) { return String(10000 + numberOf(key)); }
  byId(id: string) { return this.issues.get(`${this.project.key}-${Number(id) - 10000}`); }
  /**
   * The one search the page knows, the supplier context's: text ~ "\"<name>\"" ORDER BY updated DESC. Any
   * other JQL finds nothing here (so the setup's search for stale holds changes nothing, as before).
   */
  async searchIssues(jql: string, max: number): Promise<IssueHit[]> {
    const phrase = /^text ~ "\\"(.+)\\"" ORDER BY updated DESC$/.exec(jql)?.[1];
    if (!phrase) return [];
    const want = fold(phrase);
    return [...this.issues.values()]
      .filter((i) => fold([i.summary, ...i.description].join('\n')).includes(want))
      .sort((a, b) => b.updated.localeCompare(a.updated) || numberOf(b.key) - numberOf(a.key))
      .slice(0, max)
      .map((i) => ({
        id: this.idOf(i.key), key: i.key, summary: i.summary, updated: i.updated,
        ...(i.assignee ? { assignee: { accountId: i.assignee, accountType: 'atlassian', active: true } } : {}),
        text: [i.summary, ...i.description].join('\n'),
      }));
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
