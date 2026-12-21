// "Sign for the bank" and "Verify before upload" (4-dec): the file for the bank, approved by two
// different people and signed by the app (core/release.ts). The second approval runs the gate on every
// line again, so a supplier that went on hold in between stops the file. The private key lives in
// Forge's secret storage and never leaves the server: the page only gets the public key.
import { randomUUID } from 'node:crypto';
import { CHANGE_REQUESTS } from '../core/demo-data';
import { maskIban, normalizeIban } from '../core/iban';
import { parsePaymentFile } from '../core/payment-file';
import {
  canonicalFile, fileHash, likeness, newSigningKey, paymentChanges, signText, signatureFile, statementOf, totalOf, verifyText, withOtherAccount,
  type Release, type SigningKey,
} from '../core/release';
import { checkPaymentFile, type GateRow } from './handlers';
import { isDemoSupplier, PERSONAS } from './site';
import type { Store } from './store';

// A file is a demo file only if every line pays an invented supplier from "Try it", by id and by its demo name:
// a real supplier imported with a demo id keeps its own name, so demo personas never approve its payments (AI review, 19-dec).
/** With one account, a judge gives the second approval of a demo file as one of these invented roles. */
export const SECOND_APPROVERS = PERSONAS.filter((p) => p.id === 'demo-treasury' || p.id === 'demo-controller' || p.id === 'demo-cfo');
/** The demo's fraudster account (the fake email of request CR-1), for "Try a changed copy". */
const FRAUD = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req.newIban;
// Forge keeps at most 240 KiB per stored value: the file, its payments and the signature must fit.
const MAX_TEXT = 120_000;
const rowNote = (r: GateRow) => `Line ${r.line ?? '?'} (${r.supplier}${r.named ? `, named "${r.named}" in the file` : ''}): ${r.decision}. ${r.reason}`;

/** The site's key, made the first time a file is signed, under the gate's lock: two first signatures cannot make two keys. */
export async function signingKey(store: Store): Promise<SigningKey> {
  const k = await store.getSigningKey();
  if (k) return k;
  return store.withMandateLock(async () => {
    const again = await store.getSigningKey();
    if (again) return again;
    const fresh = newSigningKey();
    await store.putSigningKey(fresh);
    return fresh;
  });
}

/** What the page shows of a release. The full file only to its approvers (or for invented demo data), never the private key. */
export function releaseView(r: Release, viewer: string) {
  const show = r.demo || r.approvals.some((a) => a.by === viewer);
  return {
    id: r.id, state: r.state, format: r.format, demo: r.demo, sha256: r.sha256,
    payments: r.payments.map((p) => ({ line: p.line, supplier: p.supplier, account: maskIban(p.iban), amount: p.amount, currency: p.currency })),
    total: totalOf(r.payments),
    approvals: r.approvals.map((a) => ({ by: a.by, at: a.at, persona: PERSONAS.find((p) => p.id === a.by)?.label, you: a.by === viewer })),
    stopped: r.stopped, signedAt: r.signedAt, fingerprint: r.fingerprint,
    file: show ? r.text : undefined,
    signatureFile: show && r.state === 'SIGNED' ? signatureFile(r) : undefined,
    tampered: r.demo && r.state === 'SIGNED' && r.payments[0] ? withOtherAccount(r.text, r.payments[0], FRAUD) : undefined,
  };
}
export type ReleaseView = ReturnType<typeof releaseView>;

/**
 * First approval, from "Check a payment file": the file for the bank is the file itself when every
 * line is PAY, otherwise the clean file (PAY lines only). The same file twice is one release: once it
 * is signed, sending it again would pay the same suppliers twice.
 */
export async function approveFile(store: Store, text: string, by: string, now: string) {
  if (text.length > MAX_TEXT) return { ok: false as const, message: 'This file is too big to sign here (over 120,000 characters).' };
  const check = await checkPaymentFile(store, text, by);
  const whole = check.rejected.find((x) => x.whole);
  if (whole) return { ok: false as const, message: `This file cannot be approved: ${whole.reason}` };
  const bank = check.ok ? text : check.clean?.text;
  if (!bank) return { ok: false as const, message: 'No line of this file can be paid now: there is nothing to approve.' };
  const again = await checkPaymentFile(store, bank, by);
  if (!again.ok) return { ok: false as const, message: 'The file for the bank did not pass the gate. Check the payment file again.' };
  const sha256 = fileHash(bank);
  const same = (await store.listReleases()).find((r) => r.sha256 === sha256 && r.state !== 'STOPPED');
  if (same) return { ok: true as const, already: true, release: releaseView(same, by) };
  const file = parsePaymentFile(bank);
  const payments = file.lines.map((l, i) => ({
    line: l.line, supplier: again.rows[i].supplier, vendorId: again.lines[i].vendorId, name: l.name,
    iban: normalizeIban(l.iban), amount: l.amount, currency: l.currency,
  }));
  const r: Release = {
    id: `R-${now.slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 6)}`, format: file.format, text: canonicalFile(bank), sha256,
    payments, demo: payments.every((p) => isDemoSupplier(p.vendorId, p.supplier)), approvals: [{ by, at: now }], state: 'WAITING',
  };
  await store.putRelease(r);
  return { ok: true as const, already: false, release: releaseView(r, by) };
}

/**
 * Second approval, by a different person, in "Sign for the bank". The gate checks every line again
 * (a supplier may have gone on hold since the first approval); only then the app signs the file.
 */
export async function approveRelease(store: Store, id: string, accountId: string, now: string, actingAs?: string) {
  const r = await store.getRelease(id);
  if (!r) return { ok: false as const, message: 'This file is no longer here: the demo was reset, or the file was checked again. Check the payment file again in step 1.' };
  if (r.state !== 'WAITING') {
    return { ok: false as const, message: r.state === 'SIGNED' ? 'This file is already signed.' : 'This file was stopped. Check the payment file again and approve it again.' };
  }
  const persona = actingAs ? SECOND_APPROVERS.find((p) => p.id === actingAs) : undefined;
  if (actingAs && (!persona || !r.demo)) {
    return { ok: false as const, message: 'Demo personas only approve files that pay the five demo suppliers. A second real person must approve this file.' };
  }
  const by = persona?.id ?? accountId;
  if (r.approvals.some((a) => a.by === by)) {
    return { ok: false as const, fourEyes: true as const, message: 'You already approved this file. A second, different person must approve it (four eyes): ask a colleague to open this tab.' };
  }
  const check = await checkPaymentFile(store, r.text, by);
  if (!check.ok || fileHash(r.text) !== r.sha256) {
    r.state = 'STOPPED';
    r.stoppedAt = now;
    r.stoppedBy = by;
    r.stopped = check.ok ? ['The stored file no longer matches its fingerprint.'] : [...check.rows.filter((x) => x.decision !== 'PAY').map(rowNote), ...check.rejected.map((x) => `Line ${x.line}: ${x.reason}`)];
    await store.putRelease(r);
    return { ok: false as const, stopped: true as const, message: 'Not signed: the gate checked the file again and some lines can no longer be paid.', release: releaseView(r, accountId) };
  }
  const key = await signingKey(store);
  r.approvals.push({ by, at: now });
  r.state = 'SIGNED';
  r.signedAt = now;
  r.fingerprint = key.fingerprint;
  r.publicPem = key.publicPem;
  r.statement = statementOf(r, now, key.fingerprint);
  r.signature = signText(r.statement, key.privatePem);
  await store.putRelease(r);
  return { ok: true as const, release: releaseView(r, accountId) };
}

/** The tab: the site's public key and the newest files for the bank. */
export async function releasesPage(store: Store, viewer: string) {
  const key = await store.getSigningKey();
  const releases = (await store.listReleases())
    .sort((a, b) => (b.approvals[0]?.at ?? '').localeCompare(a.approvals[0]?.at ?? '') || b.id.localeCompare(a.id))
    .slice(0, 5)
    .map((r) => releaseView(r, viewer));
  return { key: key ? { fingerprint: key.fingerprint, publicPem: key.publicPem } : undefined, releases, personas: SECOND_APPROVERS };
}

const RANK = { SIGNED: 0, WAITING: 1, STOPPED: 2 } as const;

/**
 * "Verify before upload": is this exactly a signed file, and does every line still pass the gate? If
 * it is not, the signed file it most looks like says which line changed.
 */
export async function verifyFile(store: Store, text: string, viewer: string) {
  if (!text.trim()) return { verdict: 'EMPTY' as const, message: 'Paste the file you are about to upload.' };
  // The signature chosen or pasted instead of the file (18-dec, a curious judge's try): the answer was
  // "Missing columns: iban, amount". Say what it is. Only at the very start (after blank lines or a BOM,
  // which \s covers): the same words in a comment inside a changed pain.001 must not turn "changed" into
  // "not the file" (18-dec review).
  if (/^\s*(?:-----BEGIN PAYMENT GATE STATEMENT-----|Payment Gate for Jira: file for the bank, signed)/.test(text)) {
    return { verdict: 'NOT_THE_FILE' as const, message: 'This is the signature that goes next to the file, not the file for the bank. Choose or paste the file itself (CSV or SEPA pain.001): the signature names its SHA-256, so the two are checked together.' };
  }
  const sha256 = fileHash(text);
  const all = await store.listReleases();
  const exact = all.filter((r) => r.sha256 === sha256).sort((a, b) => RANK[a.state] - RANK[b.state])[0];
  const check = await checkPaymentFile(store, text, viewer);
  const notPay = [...check.rows.filter((r) => r.decision !== 'PAY').map(rowNote), ...check.rejected.map((x) => `Line ${x.line}: ${x.reason}`)];
  if (exact?.state === 'SIGNED') {
    const key = await store.getSigningKey();
    const sound = !!exact.statement && !!exact.signature && !!exact.publicPem && key?.publicPem === exact.publicPem
      && exact.statement.includes(`SHA-256 ${sha256}`) && verifyText(exact.statement, exact.signature, exact.publicPem);
    if (!sound) return { verdict: 'BAD_SIGNATURE' as const, release: releaseView(exact, viewer) };
    if (notPay.length) return { verdict: 'NOW_HELD' as const, release: releaseView(exact, viewer), lines: notPay };
    return { verdict: 'SIGNED' as const, release: releaseView(exact, viewer) };
  }
  if (exact) return { verdict: exact.state, release: releaseView(exact, viewer) };
  const file = parsePaymentFile(text);
  const lines = file.lines;
  const best = all.filter((r) => r.state === 'SIGNED')
    .map((r) => ({ r, n: likeness(r.payments, lines) }))
    .filter((x) => x.n > 0 && x.n * 2 >= x.r.payments.length)
    .sort((a, b) => b.n - a.n || (b.r.signedAt ?? '').localeCompare(a.r.signedAt ?? ''))[0];
  if (!best) return { verdict: 'UNKNOWN' as const, lines: notPay };
  const changes = paymentChanges(best.r.payments, lines, file.rejected.filter((x) => !x.whole).map((x) => x.line));
  return {
    verdict: 'CHANGED' as const, release: releaseView(best.r, viewer), lines: notPay,
    changes: changes.length ? changes : ['The payments are the same, but other text in the file changed (for example how an account is written, a reference, a date or a total).'],
  };
}
