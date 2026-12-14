// "On this site" (14-dec, night): what Confluence and Teamwork Graph add on this site, checked live and
// read-only; a missing part says what still works, and Forge's consent request is passed on only when asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteCheck } from '../src/forge/site-check.ts';
import type { GraphPage, TeamworkGraphPort } from '../src/forge/teamwork-graph.ts';

const ME = '712020:0b2c4d6e-1a2b-4c3d-8e9f-0123456789ab';
const APP = '014aa882-9d16-4345-bb75-71b974d27767';
const consentError = () => Object.assign(new Error('Authentication required'), { name: 'NEEDS_AUTHENTICATION_ERR' });

function graphWith(pagesOf: (ari: string) => Promise<GraphPage[]>, seen: string[] = []): TeamworkGraphPort {
  return {
    pagesOf: (ari) => { seen.push(ari); return pagesOf(ari); },
    commentAuthors: async () => ({}),
    pageContributors: async () => ({}),
  };
}
const page = (i: number): GraphPage => ({ id: `ari:cloud:confluence:site:page/${i}`, title: `Page ${i}` });
const part = (r: Awaited<ReturnType<typeof siteCheck>>, p: 'confluence' | 'graph') => r.checks.find((c) => c.part === p)!;

test('a site with Confluence and a Teamwork Graph that knows the person: both on, and the MCP command names this app', async () => {
  const seen: string[] = [];
  const r = await siteCheck({ confluence: async () => ({ ok: true, status: 200 }), graph: graphWith(async () => [page(1), page(2)], seen), appId: APP }, ME);
  assert.equal(part(r, 'confluence').state, 'yes');
  assert.match(part(r, 'confluence').text, /policy \(AP-POL-07\)/);
  assert.equal(part(r, 'graph').state, 'yes');
  assert.match(part(r, 'graph').text, /knows 2 Confluence pages of yours/);
  assert.deepEqual(seen, [`ari:cloud:identity::user/${ME}`], 'only the person\'s ARI goes to the graph');
  assert.equal(r.mcp, `claude mcp add --transport http payment-gate https://mcp.atlassian.com/forge/${APP}`);
});

test('a Jira-only site: Confluence is not there and the graph has nothing yet, and each line says what still works', async () => {
  const r = await siteCheck({ confluence: async () => ({ ok: false, status: 404 }), graph: graphWith(async () => []) }, ME);
  const c = part(r, 'confluence');
  assert.equal(c.state, 'no');
  assert.match(c.text, /status 404/);
  assert.match(c.text, /warnings show their rule numbers without links/);
  const g = part(r, 'graph');
  assert.equal(g.state, 'not-yet');
  assert.match(g.text, /40-50 minutes/);
  assert.match(g.text, /what the Jira search finds/);
  assert.equal(r.mcp, undefined, 'no app id, no command');
});

test('Forge asks for consent: a quiet state on the first check, the request passed on when the person asks', async () => {
  const ports = { confluence: async () => ({ ok: true, status: 200 }), graph: graphWith(async () => { throw consentError(); }) };
  const r = await siteCheck(ports, ME);
  assert.equal(part(r, 'graph').state, 'consent');
  assert.equal(part(r, 'confluence').state, 'yes', 'the other checks still answer');
  await assert.rejects(siteCheck(ports, ME, { ask: true }), (e: unknown) => (e as Error).name === 'NEEDS_AUTHENTICATION_ERR');
});

test('errors and silence never break the page: each one becomes a line, within the time box', async () => {
  const r = await siteCheck({
    confluence: async () => { throw new Error('Confluence is not available on this site'); },
    graph: graphWith(() => new Promise<GraphPage[]>(() => undefined)), // never answers
  }, ME, { timeBoxMs: 30 });
  assert.equal(part(r, 'confluence').state, 'no');
  assert.match(part(r, 'confluence').text, /Confluence is not available on this site/);
  assert.equal(part(r, 'graph').state, 'no');
  assert.match(part(r, 'graph').text, /no answer in 30 ms/);
});

test('the graph answers with an empty result and no error (a new site): "not yet", not "no"', async () => {
  const r = await siteCheck({ confluence: async () => ({ ok: true, status: 200 }), graph: graphWith(async () => { throw new Error('Teamwork Graph pages: status 200'); }) }, ME);
  assert.equal(part(r, 'graph').state, 'not-yet');
  assert.match(part(r, 'graph').text, /40-50 minutes/);
});

test('no person in the call (a demo persona or an agent): the graph is not asked at all', async () => {
  const seen: string[] = [];
  const r = await siteCheck({ confluence: async () => ({ ok: true, status: 200 }), graph: graphWith(async () => [page(1)], seen) }, 'demo-cfo');
  assert.equal(part(r, 'graph').state, 'no');
  assert.deepEqual(seen, []);
});
