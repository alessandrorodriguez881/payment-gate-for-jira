// "For your auditor" (19-dec; AI review of 19-dec, in an accounts-payable lead's role: "an export for the auditor").
// One CSV with the events the app keeps, oldest first: each supplier's history (bank-detail changes and
// every step on them, ERP imports), each payment file (approvals, signature, or why it was stopped) and
// each change to the AI agents' daily limit. Read-only. Bank accounts stay masked, as everywhere in the
// app. A cell that a spreadsheet would run as a formula (= + - @ at the start) gets a leading apostrophe.
import { maskAccountsIn } from '../core/iban';
import type { Store } from './store';
import { who } from './panel-model';

/** Why only a Jira admin can show it: it changes nothing, but it names every supplier and everyone who acted. */
export const AUDIT_WHY = 'it lists every supplier and everyone who acted on them';

export const AUDIT_COLUMNS = ['time_utc', 'area', 'subject', 'event', 'by', 'by_account_id'] as const;
type Row = { at: string; area: string; subject: string; event: string; by: string };
const APP = 'Payment Gate (the app)';
/** The page shows the newest events with the people's names (Jira draws them from the account id). */
export const AUDIT_RECENT = 10;

// Also behind spaces, and the full-width signs (fresh-eyes review, 19-dec).
const FORMULA = /^\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r]/;
export function csvCell(value: string): string {
  const safe = FORMULA.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const amounts = (payments: { amount: number; currency?: string }[]) => {
  const byCurrency = new Map<string, number>();
  for (const p of payments) byCurrency.set(p.currency ?? '', (byCurrency.get(p.currency ?? '') ?? 0) + p.amount);
  return [...byCurrency].map(([c, n]) => `${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}${c ? ` ${c}` : ''}`).join(' + ');
};

export type AuditEvent = Row & { accountId?: string };
export async function auditTrail(store: Store): Promise<{ csv: string; rows: number; recent: AuditEvent[] }> {
  // Free text (a supplier's name, the name a payment file gives a payee) can hold an account: masked, as
  // everywhere in the app (fresh-eyes review, 19-dec: a stopped file's note carried a full IBAN). Only the
  // free text: the app's own identifiers (a file id, its SHA-256, the signing key's fingerprint) can look
  // like an account too, and an auditor must read them whole (19-dec: a random one was masked now and then).
  const rows: Row[] = [];
  for (const rec of await store.listVendors()) {
    const subject = maskAccountsIn(`${rec.vendor.name} (${rec.vendor.id})`);
    for (const h of rec.history) rows.push({ at: h.at, area: 'Supplier', subject, event: maskAccountsIn(h.event), by: h.by });
  }
  for (const r of await store.listReleases()) {
    const what = maskAccountsIn(`${r.payments.length} payment${r.payments.length === 1 ? '' : 's'}, ${amounts(r.payments)}`);
    const subject = `Payment file ${r.id}${r.demo ? ' (demo)' : ''}`;
    r.approvals.forEach((a, i) => rows.push({ at: a.at, area: 'Payment file', subject, event: `Approval ${i + 1} of 2 (${what}; SHA-256 ${r.sha256.slice(0, 16)})`, by: a.by }));
    if (r.state === 'SIGNED' && r.signedAt) {
      rows.push({ at: r.signedAt, area: 'Payment file', subject, event: `Signed for the bank${r.fingerprint ? ` (key ${r.fingerprint})` : ''}`, by: APP });
    }
    if (r.state === 'STOPPED') {
      // by: the person whose approval made the gate check the file again (before 19-dec, not kept: the app).
      rows.push({ at: r.stoppedAt ?? r.approvals.at(-1)?.at ?? '', area: 'Payment file', subject, event: `Second approval refused: the gate checked the file again and stopped it. ${maskAccountsIn((r.stopped ?? []).join(' '))}`, by: r.stoppedBy ?? APP });
    }
  }
  for (const c of await store.getMandateChanges()) {
    const n = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: 2 });
    rows.push({ at: c.at, area: "AI agents' daily limit", subject: 'Every agent account', event: `${n(c.before)} → ${n(c.limit)}${c.via === 'demo' ? ' ("Set up demo")' : ''}`, by: c.by ?? 'Set up demo' });
  }
  rows.sort((a, b) => a.at.localeCompare(b.at));
  // A person is their Atlassian account id (the app keeps no names); a demo persona or the app, by name.
  const events: AuditEvent[] = rows.map((r) => {
    const w = r.by === APP || r.by === 'Set up demo' ? { name: r.by } : who(r.by);
    return 'accountId' in w && w.accountId ? { ...r, by: 'Atlassian account', accountId: w.accountId } : { ...r, by: w.name ?? r.by };
  });
  const lines = [AUDIT_COLUMNS.join(','), ...events.map((e) => [e.at, e.area, e.subject, e.event, e.by, e.accountId ?? ''].map(csvCell).join(','))];
  return { csv: `${lines.join('\n')}\n`, rows: events.length, recent: events.slice(-AUDIT_RECENT).reverse() };
}
