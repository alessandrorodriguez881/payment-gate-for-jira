// "Set up demo" also writes the policy to a Confluence page (policy-text.ts) and remembers where each
// section's anchor landed, so every warning, hold and answer can link to its rule. Confluence is
// optional: if it fails, the demo still works and the gate shows the rule numbers without links.
import { DEFAULT_POLICY } from '../core/gate';
import { anchorsFromView, policyStorage, type PolicyPageInfo } from '../core/policy-text';
import type { ConfluencePort, PageRef, SpaceRef } from './confluence';
import type { Store } from './store';

export type PolicyPageResult =
  | { ok: true; url: string; created: boolean; space?: string; linkedSections: number }
  | { ok: false; message: string };

// Where a payment policy belongs: a finance space first, then legal or compliance, then the rest in
// Confluence's order (on the dev site, 23-nov, the first space listed was "Employee Onboarding").
const FIT = [/financ|accounts? payable|\bAP\b|treasur|procure|purchas|payment|accounting|controlling/i, /legal|compliance|polic|risk|audit/i];
export function rankSpaces(spaces: SpaceRef[]): SpaceRef[] {
  const score = (s: SpaceRef) => { const i = FIT.findIndex((re) => re.test(`${s.name} ${s.key}`)); return i < 0 ? FIT.length : i; };
  return spaces.map((s, i) => ({ s, i })).sort((a, b) => score(a.s) - score(b.s) || a.i - b.i).map((x) => x.s);
}

const short = (e: unknown) => String(e instanceof Error ? e.message : e).slice(0, 240);

export async function publishPolicyPage(store: Store, confluence: ConfluencePort, now: string, agentMandate = 25_000): Promise<PolicyPageResult> {
  const title = DEFAULT_POLICY.id;
  const storage = policyStorage(DEFAULT_POLICY, agentMandate);
  try {
    let page: PageRef | undefined;
    let created = false;
    let space: string | undefined;
    const known = await store.getPolicyPage();
    if (known) page = await confluence.getPage(known.id);

    if (!page) {
      const spaces = rankSpaces(await confluence.listSpaces());
      if (spaces.length === 0) return { ok: false, message: 'No Confluence space the app can see: the policy stays inside the app, without links.' };
      const errors: string[] = [];
      // An earlier page with the same title (for example after the app was reinstalled) is reused.
      page = await confluence.findPageByTitle(title).catch(() => undefined);
      if (page) space = spaces.find((s) => s.id === page!.spaceId)?.name;
      // Otherwise, the first space that lets the app create a page.
      for (const s of page ? [] : spaces.slice(0, 5)) {
        try { page = await confluence.createPage(s.id, title, storage); created = true; space = s.name; break; } catch (e) { errors.push(`${s.key}: ${short(e)}`); }
      }
      if (!page) return { ok: false, message: `Could not create the policy page in Confluence (${errors.join('; ')}).` };
    }
    if (!created) page = await confluence.updatePage(page, storage);

    const anchors = anchorsFromView(await confluence.getPageView(page.id).catch(() => ''));
    const info: PolicyPageInfo = { id: page.id, url: page.url, title: page.title, version: page.version, anchors, updatedAt: now };
    await store.putPolicyPage(info);
    return { ok: true, url: page.url, created, space, linkedSections: Object.keys(anchors).length };
  } catch (e) {
    // Installed in Jira only (the usual case for a judge): Confluence answers 403 "not installed".
    if (/not installed/i.test(String(e instanceof Error ? e.message : e))) {
      return { ok: false, message: 'The app is not installed in Confluence on this site (that part is optional). To get the policy page, install the app in Confluence too and press "Try it in 60 seconds" (or "Reset the demo") again.' };
    }
    return { ok: false, message: `Confluence policy page not written: ${short(e)}` };
  }
}
