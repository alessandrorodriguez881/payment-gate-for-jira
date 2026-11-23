// The few Confluence calls the app makes (REST v2, as the app), behind a small port so the policy
// page logic runs in local tests with a fake (test/policy-page.test.ts). Confluence is optional:
// if the site has no Confluence, or the app is not connected to it, every call throws and the
// gate simply shows the rule numbers without links.
import api, { route } from '@forge/api';

export interface SpaceRef { id: string; key: string; name: string }
export interface PageRef { id: string; title: string; version: number; url: string; spaceId: string }

export interface ConfluencePort {
  /** Global spaces the app can see, in the order Confluence lists them. */
  listSpaces(): Promise<SpaceRef[]>;
  getPage(id: string): Promise<PageRef | undefined>;
  /** A current page with exactly this title, in any space: one call. */
  findPageByTitle(title: string): Promise<PageRef | undefined>;
  createPage(spaceId: string, title: string, storage: string): Promise<PageRef>;
  updatePage(page: PageRef, storage: string): Promise<PageRef>;
  /** The page as Confluence renders it (HTML): used to check where each section anchor landed. */
  getPageView(id: string): Promise<string>;
}

interface RawPage { id: string; title: string; spaceId: string; version?: { number: number }; _links?: { webui?: string; base?: string } }

const toRef = (p: RawPage, base?: string): PageRef => ({
  id: String(p.id), title: p.title, spaceId: String(p.spaceId), version: p.version?.number ?? 1,
  url: `${p._links?.base ?? base ?? ''}${p._links?.webui ?? ''}`,
});

async function json<T>(res: { ok: boolean; status: number; text(): Promise<string>; json(): Promise<unknown> }, what: string): Promise<T> {
  if (!res.ok) throw new Error(`Confluence ${what} failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

export class ForgeConfluence implements ConfluencePort {
  async listSpaces(): Promise<SpaceRef[]> {
    const r = await json<{ results: { id: string; key: string; name: string }[] }>(
      await api.asApp().requestConfluence(route`/wiki/api/v2/spaces?type=global&status=current&limit=25`), 'space list');
    return r.results.map((s) => ({ id: String(s.id), key: s.key, name: s.name }));
  }

  async getPage(id: string): Promise<PageRef | undefined> {
    const res = await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${id}`);
    if (res.status === 404) return undefined;
    const p = await json<RawPage & { status?: string; _links?: { webui?: string; base?: string } }>(res, 'page read');
    if (p.status && p.status !== 'current') return undefined;
    return toRef(p, await this.base());
  }

  async findPageByTitle(title: string): Promise<PageRef | undefined> {
    const r = await json<{ results: RawPage[]; _links?: { base?: string } }>(
      await api.asApp().requestConfluence(route`/wiki/api/v2/pages?title=${title}&status=current&limit=5`), 'page search');
    const hit = r.results.find((p) => p.title === title);
    return hit ? toRef(hit, r._links?.base ?? await this.base()) : undefined;
  }

  async createPage(spaceId: string, title: string, storage: string): Promise<PageRef> {
    const p = await json<RawPage>(await api.asApp().requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ spaceId, status: 'current', title, body: { representation: 'storage', value: storage } }),
    }), 'page create');
    return toRef(p, await this.base());
  }

  async updatePage(page: PageRef, storage: string): Promise<PageRef> {
    const p = await json<RawPage>(await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${page.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        id: page.id, status: 'current', title: page.title,
        body: { representation: 'storage', value: storage },
        version: { number: page.version + 1, message: 'Updated by the Payment Gate app' },
      }),
    }), 'page update');
    return toRef(p, await this.base());
  }

  async getPageView(id: string): Promise<string> {
    const p = await json<{ body?: { view?: { value?: string } } }>(
      await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${id}?body-format=view`), 'page view');
    return p.body?.view?.value ?? '';
  }

  // The site address (https://<site>.atlassian.net/wiki), from any v2 list answer's _links.base.
  private baseUrl?: string;
  private async base(): Promise<string> {
    if (this.baseUrl) return this.baseUrl;
    const res = await api.asApp().requestConfluence(route`/wiki/api/v2/spaces?limit=1`);
    const r = res.ok ? ((await res.json()) as { _links?: { base?: string } }) : {};
    this.baseUrl = r._links?.base ?? '';
    return this.baseUrl;
  }
}
