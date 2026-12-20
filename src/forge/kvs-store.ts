// Store backed by the Forge Key-Value Store. The local tests use MemoryStore; only the agent trail's
// marker is also checked here against a faked Forge fetch (test/agent-trail.test.ts, 16-dec).
// Query API checked against @forge/kvs 2.1.2 types (17-nov); behaviour checked on the dev site.
import { createHash } from 'node:crypto';
import { kvs, WhereConditions } from '@forge/kvs';
import type { ScheduledPayment } from '../core/gate';
import type { PolicyPageInfo } from '../core/policy-text';
import type { Release, SigningKey } from '../core/release';
import { MANDATE_CHANGES_KEPT, MandateBusy, agentTrailKey, invoiceKey, type ClearedInvoice, type DayUse, type IssueRecord, type MandateChange, type Store, type VendorRecord } from './store';
import type { Entry, PrivacyStorage } from './privacy';

const VENDOR = 'vendor:';
const RELEASE = 'release:';
// Forge KVS keys must match ^(?!\s+$)[a-zA-Z0-9:._\s-#]+$ (seen on the dev site, 17-nov): no '*'.
const KEY_OK = /^[a-zA-Z0-9:._#-]+$/;
const mandateKey = (agentId: string) => (agentId === '*' ? 'mandate:default' : `mandate:agent:${agentId}`);
// Day, issue and agent as they are (account ids and issue keys are valid key characters); anything else
// hashed, so an odd id still gets its own marker instead of a crash.
const trailKey = (agentId: string, issueKey: string, day: string) => {
  const key = `agent-trail:${day}:${issueKey}:${agentId}`;
  return KEY_OK.test(key) && key.length <= 300 ? key : `agent-trail:${createHash('sha256').update(agentTrailKey(agentId, issueKey, day)).digest('hex')}`;
};

export class KvsStore implements Store {
  // An id with characters Forge keys do not allow cannot be a stored supplier: unknown, not a crash.
  async getVendor(id: string) { return KEY_OK.test(id) ? ((await kvs.get(`${VENDOR}${id}`)) as VendorRecord | undefined) : undefined; }
  async putVendor(rec: VendorRecord) { await kvs.set(`${VENDOR}${rec.vendor.id}`, rec); }
  async listVendors() {
    const out: VendorRecord[] = [];
    let cursor: string | undefined;
    do {
      let q = kvs.query().where('key', WhereConditions.beginsWith(VENDOR)).limit(100);
      if (cursor) q = q.cursor(cursor);
      const page = await q.getMany();
      out.push(...page.results.map((r: { value: unknown }) => r.value as VendorRecord));
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  }
  async getPayments() { return ((await kvs.get('payments')) as ScheduledPayment[] | undefined) ?? []; }
  async putPayments(p: ScheduledPayment[]) { await kvs.set('payments', p); }
  async getMandate(agentId: string) {
    const own = KEY_OK.test(agentId) ? ((await kvs.get(mandateKey(agentId))) as number | undefined) : undefined;
    return own ?? ((await kvs.get(mandateKey('*'))) as number | undefined) ?? 0;
  }
  async putMandate(agentId: string, limit: number) {
    if (agentId !== '*' && !KEY_OK.test(agentId)) throw new Error(`Agent id "${agentId}" cannot be stored as a mandate key.`);
    await kvs.set(mandateKey(agentId), limit);
  }
  // One key for the day's totals: agent ids go inside the value, so they never hit the key rules.
  // Read and add happen inside withMandateLock (handlers.ts), so parallel calls cannot both pass.
  async getMandateUsed(agentId: string, day: string) {
    const u = (await kvs.get('mandate:used')) as DayUse | undefined;
    return u && u.day === day ? u.byAgent[agentId] ?? 0 : 0;
  }
  // The day's invoices live in the same value as the totals, so a new day starts with none.
  async addMandateUsed(agentId: string, day: string, amount: number, invoice?: { ref: string } & ClearedInvoice) {
    const u = (await kvs.get('mandate:used')) as DayUse | undefined;
    const today: DayUse = u && u.day === day ? u : { day, byAgent: {} };
    today.byAgent[agentId] = (today.byAgent[agentId] ?? 0) + amount;
    if (invoice) {
      const { ref, ...cleared } = invoice;
      (today.invoices ??= {})[invoiceKey(agentId, ref)] = cleared;
    }
    await kvs.set('mandate:used', today);
  }
  async getClearedInvoice(agentId: string, day: string, ref: string) {
    const u = (await kvs.get('mandate:used')) as DayUse | undefined;
    return u && u.day === day ? u.invoices?.[invoiceKey(agentId, ref)] : undefined;
  }
  async resetMandateUsed() { await kvs.set('mandate:used', { day: '', byAgent: {} }); }
  async getMandateDay(day: string) {
    const u = (await kvs.get('mandate:used')) as DayUse | undefined;
    return u && u.day === day ? { ...u.byAgent } : {};
  }
  async getMandateChanges() { return ((await kvs.get('mandate:changes')) as MandateChange[] | undefined) ?? []; }
  async addMandateChange(c: MandateChange) {
    await kvs.set('mandate:changes', [c, ...(await this.getMandateChanges())].slice(0, MANDATE_CHANGES_KEPT));
  }
  // A lock key written with FAIL_IF_EXISTS: only one caller can create it. It expires by itself after
  // 15 s, so a crashed call never blocks the gate for long. If it cannot be taken in about 5 s, the
  // check is not run (MandateBusy) and the agent gets ESCALATE: never PAY without the lock.
  async withMandateLock<T>(fn: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + 5_000;
    for (;;) {
      try {
        await kvs.set('lock:mandate', Date.now(), { ttl: { value: 15, unit: 'SECONDS' }, keyPolicy: 'FAIL_IF_EXISTS' });
        break;
      } catch {
        if (Date.now() > deadline) throw new MandateBusy('The payment gate is busy with another payment.');
        await new Promise((r) => setTimeout(r, 100 + Math.floor(Math.random() * 150)));
      }
    }
    try { return await fn(); } finally { await kvs.delete('lock:mandate'); }
  }
  async getDemoIssues() { return ((await kvs.get('demo:issues')) as Record<string, string> | undefined) ?? {}; }
  async putDemoIssues(map: Record<string, string>) { await kvs.set('demo:issues', map); }
  // References are random UUIDs and issue keys are letters, digits and a dash: both valid key characters.
  // Anything else read from an issue cannot be a stored reference: unknown, not a crash.
  async getIssueRecord(ref: string) { return KEY_OK.test(ref) ? ((await kvs.get(`ref:${ref}`)) as IssueRecord | undefined) : undefined; }
  async putIssueRecord(ref: string, rec: IssueRecord) { await kvs.set(`ref:${ref}`, rec); }
  async getIssueRef(issueKey: string) { return KEY_OK.test(issueKey) ? ((await kvs.get(`issue:${issueKey}`)) as string | undefined) : undefined; }
  async putIssueRef(issueKey: string, ref: string) { await kvs.set(`issue:${issueKey}`, ref); }
  async getPolicyPage() { return (await kvs.get('policy:page')) as PolicyPageInfo | undefined; }
  async putPolicyPage(page: PolicyPageInfo) { await kvs.set('policy:page', page); }
  // Release ids are made by the app (R-YYYYMMDD- and 6 hex digits); anything else is unknown, not a crash.
  async getRelease(id: string) { return KEY_OK.test(id) ? ((await kvs.get(`${RELEASE}${id}`)) as Release | undefined) : undefined; }
  async putRelease(r: Release) { await kvs.set(`${RELEASE}${r.id}`, r); }
  async listReleases() {
    const out: Release[] = [];
    let cursor: string | undefined;
    do {
      let q = kvs.query().where('key', WhereConditions.beginsWith(RELEASE)).limit(100);
      if (cursor) q = q.cursor(cursor);
      const page = await q.getMany();
      out.push(...page.results.map((r: { value: unknown }) => r.value as Release));
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  }
  async deleteRelease(id: string) { if (KEY_OK.test(id)) await kvs.delete(`${RELEASE}${id}`); }
  // Secret storage: encrypted, not returned by queries, and only this server code reads it.
  async getSigningKey() { return (await kvs.getSecret('signing:key')) as SigningKey | undefined; }
  async putSigningKey(k: SigningKey) { await kvs.setSecret('signing:key', k); }
  // Read first, so the usual repeat (the same agent asking again today) is one read and no error. Then
  // written with FAIL_IF_EXISTS, as the mandate lock is, so of two calls at once only one writes: the
  // other throws, and the trail logs it and writes no comment. It expires by itself after 48 hours.
  async markAgentTrail(agentId: string, issueKey: string, day: string) {
    const key = trailKey(agentId, issueKey, day);
    if ((await kvs.get(key)) !== undefined) return false;
    await kvs.set(key, day, { ttl: { value: 48 * 3600, unit: 'SECONDS' }, keyPolicy: 'FAIL_IF_EXISTS' });
    return true;
  }
}

/**
 * The personal data report's view of the store (privacy.ts, 20-dec): every key with its value, a rewrite
 * that reads the key again first, and a delete. The agents' day is rewritten under the gate's lock, as every
 * payment check reads and adds to it (handlers.ts), so a report never loses a total being added.
 */
export function kvsPrivacyStorage(store: KvsStore): PrivacyStorage {
  return {
    async list() {
      const out: Entry[] = [];
      let cursor: string | undefined;
      do {
        let q = kvs.query().limit(100);
        if (cursor) q = q.cursor(cursor);
        const page = await q.getMany();
        out.push(...page.results.map((r: { key: string; value: unknown }) => ({ key: r.key, value: r.value })));
        cursor = page.nextCursor;
      } while (cursor);
      return out;
    },
    async rewrite(key, fn) {
      const run = async () => {
        const before = await kvs.get(key);
        if (before === undefined) return false;
        const after = fn(before);
        if (JSON.stringify(after) === JSON.stringify(before)) return false;
        await kvs.set(key, after);
        return true;
      };
      return key === 'mandate:used' ? store.withMandateLock(run) : run();
    },
    async delete(key) { await kvs.delete(key); },
  };
}
