// Store backed by the Forge Key-Value Store. Not loaded by the local tests (they use MemoryStore).
// DRAFT: written from the @forge/kvs docs; to be checked on the dev site (❓ query API details).
import { kvs, WhereConditions } from '@forge/kvs';
import type { ScheduledPayment } from '../core/gate.ts';
import type { Store, VendorRecord } from './store.ts';

const VENDOR = 'vendor:';

export class KvsStore implements Store {
  async getVendor(id: string) { return (await kvs.get(`${VENDOR}${id}`)) as VendorRecord | undefined; }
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
    return ((await kvs.get(`mandate:${agentId}`)) as number | undefined) ?? ((await kvs.get('mandate:*')) as number | undefined) ?? 0;
  }
  async putMandate(agentId: string, limit: number) { await kvs.set(`mandate:${agentId}`, limit); }
}
