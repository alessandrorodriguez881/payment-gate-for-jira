// Storage seam: the handlers only talk to this interface. In Forge it is backed by the
// Key-Value Store (@forge/kvs, see kvs-store.ts); in the tests by MemoryStore.
import type { ChangeRequest, ChangeStatus, Requirements, RunLine, ScheduledPayment, Signal, Vendor, Verification } from '../core/gate';
import type { PolicyPageInfo } from '../core/policy-text';
import type { Release, SigningKey } from '../core/release';

export interface PendingChange {
  request: ChangeRequest;
  issueKey: string;                 // the Jira issue that holds the evidence
  signals: Signal[];
  requirements: Requirements;
  verification: Verification;
  status: ChangeStatus;
}

export interface VendorRecord {
  vendor: Vendor;
  owners: string[];                 // accountIds of colleagues who work with this supplier
  pending?: PendingChange;
  rejectedIbans: string[];
  history: { at: string; event: string; by: string }[];
  /** The issues whose request put this supplier on hold: a late "created" event never applies one again. */
  applied?: string[];
  /**
   * The phone numbers and email domains that ERP imports showed and that are not on file (15-dec;
   * planImport's contact key). Only one that no earlier import showed is dated as a recent contact
   * change, so importing the same details again does not keep the sign on for ever. A file whose cell
   * matches the details on file clears what was kept for that cell; an empty cell keeps it.
   */
  erpContact?: string;
}

export interface Store {
  getVendor(id: string): Promise<VendorRecord | undefined>;
  putVendor(rec: VendorRecord): Promise<void>;
  listVendors(): Promise<VendorRecord[]>;
  getPayments(): Promise<ScheduledPayment[]>;
  putPayments(p: ScheduledPayment[]): Promise<void>;
  getMandate(agentId: string): Promise<number>;
  putMandate(agentId: string, limit: number): Promise<void>;
  /** What the gate already answered PAY to for this agent on this UTC day (YYYY-MM-DD). */
  getMandateUsed(agentId: string, day: string): Promise<number>;
  /**
   * Adds a cleared payment to the agent's day. With an invoice number it also keeps that payment, so
   * asking again about the same invoice is not counted twice (final review, 2-dec).
   */
  addMandateUsed(agentId: string, day: string, amount: number, invoice?: { ref: string } & ClearedInvoice): Promise<void>;
  /** The payment this agent already cleared today under this invoice number, if any. */
  getClearedInvoice(agentId: string, day: string, ref: string): Promise<ClearedInvoice | undefined>;
  /** "Set up demo" starts every agent's day from zero again. */
  resetMandateUsed(): Promise<void>;
  /** What the gate cleared today (UTC day, YYYY-MM-DD) for each agent account (the Settings tab, 19-dec). */
  getMandateDay(day: string): Promise<Record<string, number>>;
  /** The last changes to the agents' daily limit, newest first (the Settings tab and "Set up demo"). */
  getMandateChanges(): Promise<MandateChange[]>;
  addMandateChange(c: MandateChange): Promise<void>;
  /**
   * Runs fn alone: no other mandate check runs at the same time, so two parallel calls cannot both
   * read the same daily total and both pass (fresh-eyes review, 21-nov). Throws MandateBusy if the
   * lock cannot be taken in time; the caller then answers ESCALATE.
   */
  withMandateLock<T>(fn: () => Promise<T>): Promise<T>;
  /** Demo only: which Jira issue holds each sample request (CR-1 → PAY-3), so "Set up demo" can be re-run. */
  getDemoIssues(): Promise<Record<string, string>>;
  putDemoIssues(map: Record<string, string>): Promise<void>;
  /**
   * What the app keeps for each Jira issue it made or took in (S1, 23-nov): the full request or the
   * run's lines live here, under a random reference, and the issue carries only that reference and
   * masked accounts. A record knows its issue and the issue's key points back to it, so a reference
   * copied onto another issue is refused.
   */
  getIssueRecord(ref: string): Promise<IssueRecord | undefined>;
  putIssueRecord(ref: string, rec: IssueRecord): Promise<void>;
  getIssueRef(issueKey: string): Promise<string | undefined>;
  putIssueRef(issueKey: string, ref: string): Promise<void>;
  /** The Confluence page with the policy, once "Set up demo" wrote it (policy-text.ts). */
  getPolicyPage(): Promise<PolicyPageInfo | undefined>;
  putPolicyPage(page: PolicyPageInfo): Promise<void>;
  /** "Sign for the bank" (4-dec): each file for the bank, waiting for its second approval, signed or stopped. */
  getRelease(id: string): Promise<Release | undefined>;
  putRelease(r: Release): Promise<void>;
  listReleases(): Promise<Release[]>;
  deleteRelease(id: string): Promise<void>;
  /** The site's signing key. In Forge it lives in secret storage (encrypted) and never goes to the page. */
  getSigningKey(): Promise<SigningKey | undefined>;
  putSigningKey(k: SigningKey): Promise<void>;
  /**
   * The trail of an AI agent's ask (16-dec, agent-trail.ts): true only the first time for this agent, this
   * issue and this UTC day (YYYY-MM-DD), so the issue gets one comment a day per agent however often it
   * asks. Of two calls at the same time, only one gets true.
   */
  markAgentTrail(agentId: string, issueKey: string, day: string): Promise<boolean>;
}

/**
 * by: who logged the request or made the run, as the app saw it (never read from the Jira issue).
 * byApp: the app created the issue, so it may move it to Done; a ticket it took in stays the team's.
 */
export type IssueRecord =
  | { kind: 'request'; request: ChangeRequest; by: string; issueKey?: string; byApp?: true }
  | { kind: 'run'; lines: RunLine[]; by: string; issueKey?: string; byApp?: true };

export class MandateBusy extends Error {}

/**
 * A change to the agents' daily limit (19-dec): when, the new and the old limit, and who made it. via
 * "settings" is a Jira admin on the Settings tab (by: their account); "demo" is "Set up demo".
 */
export type MandateChange = { at: string; limit: number; before: number; via: 'settings' | 'demo'; by?: string };
/** How many changes the app keeps: enough to see who changed the limit lately, never a growing list. */
export const MANDATE_CHANGES_KEPT = 20;

/** A payment the gate already cleared for an agent today, kept under its invoice number. */
export type ClearedInvoice = { vendorId: string; account: string; amount: number };
/** One entry per agent and invoice; JSON keeps any agent id and invoice text apart. */
export const invoiceKey = (agentId: string, ref: string) => JSON.stringify([agentId, ref]);
/** The keys Forge storage accepts (its ForgeKvsError says so); the memory store refuses the rest too, so the tests see it. */
export const FORGE_KEY = /^(?!\s+$)[a-zA-Z0-9:._\s#-]+$/;
const forgeKey = (key: string) => {
  if (!FORGE_KEY.test(key)) throw new Error(`Field 'key' must match pattern ${FORGE_KEY}: ${key.slice(0, 80)}`);
  return key;
};
/** The agents' day: totals and invoices together, so a new day starts with neither. */
export type DayUse = { day: string; byAgent: Record<string, number>; invoices?: Record<string, ClearedInvoice> };
/** One trail marker per UTC day, issue and agent; JSON keeps any agent id and issue key apart. */
export const agentTrailKey = (agentId: string, issueKey: string, day: string) => JSON.stringify([day, issueKey, agentId]);

export class MemoryStore implements Store {
  vendors = new Map<string, VendorRecord>();
  payments: ScheduledPayment[] = [];
  mandates = new Map<string, number>();
  demoIssues: Record<string, string> = {};
  used: DayUse = { day: '', byAgent: {} };
  async getVendor(id: string) { const r = this.vendors.get(id); return r ? structuredClone(r) : undefined; }
  async putVendor(rec: VendorRecord) { this.vendors.set(rec.vendor.id, structuredClone(rec)); }
  async listVendors() { return [...this.vendors.values()].map((r) => structuredClone(r)); }
  async getPayments() { return structuredClone(this.payments); }
  async putPayments(p: ScheduledPayment[]) { this.payments = structuredClone(p); }
  async getMandate(agentId: string) { return this.mandates.get(agentId) ?? this.mandates.get('*') ?? 0; }
  async putMandate(agentId: string, limit: number) { this.mandates.set(agentId, limit); }
  async getMandateUsed(agentId: string, day: string) { return this.used.day === day ? this.used.byAgent[agentId] ?? 0 : 0; }
  async addMandateUsed(agentId: string, day: string, amount: number, invoice?: { ref: string } & ClearedInvoice) {
    if (this.used.day !== day) this.used = { day, byAgent: {} };
    this.used.byAgent[agentId] = (this.used.byAgent[agentId] ?? 0) + amount;
    if (invoice) {
      const { ref, ...cleared } = invoice;
      (this.used.invoices ??= {})[invoiceKey(agentId, ref)] = cleared;
    }
  }
  async getClearedInvoice(agentId: string, day: string, ref: string) {
    const c = this.used.day === day ? this.used.invoices?.[invoiceKey(agentId, ref)] : undefined;
    return c ? { ...c } : undefined;
  }
  async resetMandateUsed() { this.used = { day: '', byAgent: {} }; }
  mandateChanges: MandateChange[] = [];
  async getMandateDay(day: string) { return this.used.day === day ? { ...this.used.byAgent } : {}; }
  async getMandateChanges() { return structuredClone(this.mandateChanges); }
  async addMandateChange(c: MandateChange) { this.mandateChanges = [structuredClone(c), ...this.mandateChanges].slice(0, MANDATE_CHANGES_KEPT); }
  private queue: Promise<unknown> = Promise.resolve();
  withMandateLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
  async getDemoIssues() { return { ...this.demoIssues }; }
  async putDemoIssues(map: Record<string, string>) { this.demoIssues = { ...map }; }
  records = new Map<string, IssueRecord>();
  refs = new Map<string, string>();
  async getIssueRecord(ref: string) { const r = this.records.get(ref); return r ? structuredClone(r) : undefined; }
  async putIssueRecord(ref: string, rec: IssueRecord) { forgeKey(`ref:${ref}`); this.records.set(ref, structuredClone(rec)); }
  async getIssueRef(issueKey: string) { return this.refs.get(issueKey); }
  async putIssueRef(issueKey: string, ref: string) { forgeKey(`issue:${issueKey}`); this.refs.set(issueKey, ref); }
  private policyPage?: PolicyPageInfo;
  async getPolicyPage() { return this.policyPage ? structuredClone(this.policyPage) : undefined; }
  async putPolicyPage(page: PolicyPageInfo) { this.policyPage = structuredClone(page); }
  releases = new Map<string, Release>();
  signingKey?: SigningKey;
  async getRelease(id: string) { const r = this.releases.get(id); return r ? structuredClone(r) : undefined; }
  async putRelease(r: Release) { this.releases.set(r.id, structuredClone(r)); }
  async listReleases() { return [...this.releases.values()].map((r) => structuredClone(r)); }
  async deleteRelease(id: string) { this.releases.delete(id); }
  async getSigningKey() { return this.signingKey ? { ...this.signingKey } : undefined; }
  async putSigningKey(k: SigningKey) { this.signingKey = { ...k }; }
  agentTrails = new Set<string>();
  async markAgentTrail(agentId: string, issueKey: string, day: string) {
    const key = agentTrailKey(agentId, issueKey, day);
    if (this.agentTrails.has(key)) return false;
    this.agentTrails.add(key);
    return true;
  }
}
