// Store backed by the Forge Key-Value Store. Not loaded by the local tests (they use MemoryStore).
// Query API checked against @forge/kvs 2.1.2 types (17-nov); behaviour checked on the dev site.
import { kvs, WhereConditions } from '@forge/kvs';
import type { ScheduledPayment } from '../core/gate';
import type { FormSubmission, Store, VendorRecord } from './store';

const VENDOR = 'vendor:';
// Forge KVS keys must match ^(?!\s+$)[a-zA-Z0-9:._\s-#]+$ (seen on the dev site, 17-nov): no '*'.
const KEY_OK = /^[a-zA-Z0-9:._#-]+$/;
const mandateKey = (agentId: string) => (agentId === '*' ? 'mandate:default' : `mandate:agent:${agentId}`);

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
  // Not atomic (KVS has no lock): two agents answered PAY in the same instant could lose one add.
  async getMandateUsed(agentId: string, day: string) {
    const u = (await kvs.get('mandate:used')) as { day: string; byAgent: Record<string, number> } | undefined;
    return u && u.day === day ? u.byAgent[agentId] ?? 0 : 0;
  }
  async addMandateUsed(agentId: string, day: string, amount: number) {
    const u = (await kvs.get('mandate:used')) as { day: string; byAgent: Record<string, number> } | undefined;
    const today = u && u.day === day ? u : { day, byAgent: {} as Record<string, number> };
    today.byAgent[agentId] = (today.byAgent[agentId] ?? 0) + amount;
    await kvs.set('mandate:used', today);
  }
  async resetMandateUsed() { await kvs.set('mandate:used', { day: '', byAgent: {} }); }
  async getDemoIssues() { return ((await kvs.get('demo:issues')) as Record<string, string> | undefined) ?? {}; }
  async putDemoIssues(map: Record<string, string>) { await kvs.set('demo:issues', map); }
  // Tokens are random UUIDs (hex and dashes), always valid key characters.
  async getFormSubmission(token: string) {
    return KEY_OK.test(token) ? ((await kvs.get(`form:${token}`)) as FormSubmission | undefined) : undefined;
  }
  async putFormSubmission(token: string, sub: FormSubmission) { await kvs.set(`form:${token}`, sub); }
}
