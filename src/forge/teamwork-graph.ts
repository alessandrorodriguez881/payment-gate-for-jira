// Atlassian's Teamwork Graph (11-dec), read-only, behind a small port so the supplier context runs in
// local tests with a fake (test/teamwork-context.test.ts). ForgeTeamworkGraph is the real one: Forge's
// api.asUser().requestTeamworkGraph with three of Atlassian's curated queries (new apps get no raw
// Cypher). The API is in Preview: its schema can change, with a month's notice. Only IDs (ARIs) go to
// the graph: the issues and pages the panel already found, and the person looking.
import api from '@forge/api';

/** A Confluence page as the graph returns it. id is its ARI. */
export interface GraphPage { id: string; title: string; url?: string; updatedAt?: string }

export interface TeamworkGraphPort {
  /** Who wrote comments on each Jira work item in the last 90 days (jiraWorkItemComments), by the item's ARI. */
  commentAuthors(issueAris: string[]): Promise<Record<string, string[]>>;
  /** Confluence pages the user created, watches or is mentioned in, last 90 days (atlassianUserContent). */
  pagesOf(userAri: string): Promise<GraphPage[]>;
  /** Who contributed to each Confluence page (confluencePageContributors), by the page's ARI. */
  pageContributors(pageAris: string[]): Promise<Record<string, string[]>>;
}

/** Only ARIs ever go to the graph (ari:cloud:jira:<site>:issue/123, ari:cloud:identity::user/<account>). */
const ARI = /^ari:cloud:[a-z-]+:[A-Za-z0-9-]*:[a-z-]+\/[A-Za-z0-9:._-]+$/;
export const onlyAris = (xs: string[]) => xs.filter((x) => typeof x === 'string' && ARI.test(x));

// The docs type a comment's author as "User" without saying whether that is an interface or a union,
// and do not list every field of the types a curated query returns. So each query has a second shape;
// the first one the graph accepts is remembered. 25 is the most a curated query returns per call.
const range = (n: number) => [...Array(n).keys()];
const AUTHOR = ['author { __typename accountId }', 'author { __typename ... on AtlassianUser { accountId } }'];
const USER = ['... on AtlassianUser { accountId }', 'accountId'];
const PAGE = ['id title webUrl lastUpdatedAt', 'id title'];

const commentsQuery = (n: number, author: string) => `query paymentGate_supplierComments(${range(n).map((i) => `$i${i}: ID!`).join(', ')}) {
${range(n).map((i) => `  c${i}: jiraWorkItemComments(id: $i${i}, since: "P90D", first: 25) { edges { node { __typename ... on JiraWorkItemComment { ${author} } } } }`).join('\n')}
}`;
const contributorsQuery = (n: number, user: string) => `query paymentGate_pageContributors(${range(n).map((i) => `$p${i}: ID!`).join(', ')}) {
${range(n).map((i) => `  p${i}: confluencePageContributors(id: $p${i}, first: 25) { edges { node { __typename ${user} } } }`).join('\n')}
}`;
const pagesQuery = (fields: string) => `query paymentGate_userPages($user: ID!) {
  atlassianUserContent(userId: $user, first: 25) { edges { node { __typename ... on ConfluencePage { ${fields} } } } }
}`;

type Node = Record<string, unknown>;
const nodes = (connection: unknown): Node[] => {
  const edges = (connection as { edges?: unknown } | null | undefined)?.edges;
  return Array.isArray(edges) ? edges.map((e) => (e as { node?: unknown } | null)?.node).filter((n): n is Node => !!n && typeof n === 'object') : [];
};
const text = (x: unknown) => (typeof x === 'string' && x ? x : undefined);
/** A person's account id; an app, a bot, a service-desk customer or a user of another tool is not one. */
const personOf = (u: unknown): string | undefined => {
  const o = u as { accountId?: unknown; __typename?: unknown } | null | undefined;
  const id = text(o?.accountId);
  return id && !/app|bot|customer|external/i.test(String(o?.__typename ?? '')) ? id : undefined;
};
const unique = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];

export class ForgeTeamworkGraph implements TeamworkGraphPort {
  /** The shape of each query that the graph last accepted. */
  private working: Record<string, number> = {};

  async commentAuthors(issueAris: string[]) {
    const aris = onlyAris(issueAris).slice(0, 10);
    if (!aris.length) return {};
    const data = await this.ask('comments', AUTHOR.map((a) => commentsQuery(aris.length, a)), Object.fromEntries(aris.map((a, i) => [`i${i}`, a])), 'paymentGate_supplierComments');
    return Object.fromEntries(aris.map((a, i) => [a, unique(nodes(data[`c${i}`]).map((n) => personOf(n.author)))]));
  }

  async pagesOf(userAri: string) {
    const [user] = onlyAris([userAri]);
    if (!user) return [];
    const data = await this.ask('pages', PAGE.map(pagesQuery), { user }, 'paymentGate_userPages');
    return nodes(data.atlassianUserContent).flatMap((n): GraphPage[] => {
      const id = text(n.id);
      const title = text(n.title);
      if (!id || !title || (n.__typename !== undefined && n.__typename !== 'ConfluencePage')) return [];
      return [{ id, title, url: text(n.webUrl), updatedAt: text(n.lastUpdatedAt) }];
    });
  }

  async pageContributors(pageAris: string[]) {
    const aris = onlyAris(pageAris).slice(0, 10);
    if (!aris.length) return {};
    const data = await this.ask('contributors', USER.map((u) => contributorsQuery(aris.length, u)), Object.fromEntries(aris.map((a, i) => [`p${i}`, a])), 'paymentGate_pageContributors');
    return Object.fromEntries(aris.map((a, i) => [a, unique(nodes(data[`p${i}`]).map(personOf))]));
  }

  /**
   * One curated query, as the person looking (the graph shows only what they may see). A shape the
   * schema refuses comes back with errors and no data (or a 400): then the other shape is tried. A
   * missing scope is not an error: the graph leaves those objects out. Forge's request for consent
   * (NEEDS_AUTHENTICATION_ERR) is passed on.
   */
  private async ask(kind: string, docs: string[], variables: Record<string, string>, operation: string): Promise<Record<string, unknown>> {
    const first = this.working[kind] ?? 0;
    let why = 'no data';
    for (let k = 0; k < docs.length; k++) {
      const i = (first + k) % docs.length;
      const res = await api.asUser().requestTeamworkGraph(docs[i], variables, operation);
      if (!res.ok && res.status !== 400) throw new Error(`Teamwork Graph ${kind} failed (${res.status})`);
      const body = (await res.json().catch(() => ({}))) as { data?: Record<string, unknown> | null; errors?: { message?: unknown }[] };
      if (body.data && Object.values(body.data).some((v) => v !== null && v !== undefined)) {
        this.working[kind] = i;
        return body.data;
      }
      why = String(body.errors?.[0]?.message ?? `status ${res.status}`);
    }
    throw new Error(`Teamwork Graph ${kind}: ${why.slice(0, 160)}`);
  }
}
