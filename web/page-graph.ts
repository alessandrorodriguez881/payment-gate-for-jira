// The browser page (web/): Teamwork Graph, as the page has it (18-dec). The panel's "What the team knows"
// runs the app's own code (src/forge/supplier-context.ts) on the page's Jira and on this graph. On a site,
// Teamwork Graph answers from what people did there; the page has no other people, so one invented answer
// stands in for it: a buyer commented on the issue that asked Luma Print for a quote. No Confluence pages.
import type { GraphPage, TeamworkGraphPort } from '../src/forge/teamwork-graph';
import { DEMO_HISTORY } from '../src/forge/site';
import type { PageJira } from './page-jira';

/** An invented Atlassian account id: the page shows it by the name below, never as a real person. */
export const BUYER = '712020:00000000-0000-4000-8000-00000000b001';
/** How the page names the accounts the graph returns. */
export const PEOPLE: Record<string, string> = { [BUYER]: 'Buyer who asked Luma for the quote (invented)' };
/** The cloud id the page passes for the ARIs, as Forge passes the site's. */
export const CLOUD_ID = 'demo-site';

const QUOTE = DEMO_HISTORY.find((h) => h.id === 'HIST-LUMA-2')?.summary;

export class PageGraph implements TeamworkGraphPort {
  private readonly jira: PageJira;
  constructor(jira: PageJira) { this.jira = jira; }

  /** jiraWorkItemComments: the buyer on the quote issue, and nobody on any other. */
  async commentAuthors(issueAris: string[]) {
    const out: Record<string, string[]> = {};
    for (const ari of issueAris) {
      const id = /^ari:cloud:jira:[^:]*:issue\/(\d+)$/.exec(ari)?.[1];
      const issue = id ? this.jira.byId(id) : undefined;
      if (issue && QUOTE && issue.summary === QUOTE) out[ari] = [BUYER];
    }
    return out;
  }

  async pagesOf(): Promise<GraphPage[]> { return []; }

  async pageContributors(): Promise<Record<string, string[]>> { return {}; }
}
