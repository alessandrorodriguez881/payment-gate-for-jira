// The file for the bank, signed (4-dec): after the check, two different people approve the file for
// the bank ("four eyes", as the distributed electronic signature banks use for payment files) and the
// app signs it with its own Ed25519 key. Before the upload, "Verify before upload" says whether a file
// is exactly the signed one and, if not, which line changed. Between the check and the bank portal a
// file can still be changed (malware on a PC, an insider, a wrong copy): the signature closes that gap.
// Line endings and a byte-order mark do not count (an editor may change them); every other character does.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { maskIban, normalizeIban } from './iban';
import type { FileLine } from './payment-file';

export interface SigningKey { privatePem: string; publicPem: string; fingerprint: string }

/** One payment of the file for the bank, as it was approved. */
export interface ReleasePayment { line: number; supplier: string; vendorId: string; name?: string; iban: string; amount: number; currency?: string }

export interface Release {
  id: string;
  format: 'csv' | 'pain.001';
  text: string;                     // the file for the bank, exactly as approved
  sha256: string;                   // fileHash(text)
  payments: ReleasePayment[];
  demo: boolean;                    // every payment goes to an invented demo supplier
  approvals: { by: string; at: string }[];
  state: 'WAITING' | 'SIGNED' | 'STOPPED';
  stopped?: string[];               // why the second check stopped it
  signedAt?: string;
  statement?: string;               // the text the app signed
  signature?: string;               // Ed25519 signature of the statement, base64
  publicPem?: string;
  fingerprint?: string;
}

export const canonicalFile = (text: string) => text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').trim();
export const fileHash = (text: string) => createHash('sha256').update(canonicalFile(text), 'utf8').digest('hex');

/** The first 16 hex digits of the public key's SHA-256, in groups of 4: what a person compares. */
export function fingerprintOf(publicPem: string): string {
  const der = createPublicKey(publicPem).export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex').slice(0, 16).toUpperCase().match(/.{4}/g)!.join(' ');
}

export function newSigningKey(): SigningKey {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return { privatePem: privateKey, publicPem: publicKey, fingerprint: fingerprintOf(publicKey) };
}

export const signText = (text: string, privatePem: string) => sign(null, Buffer.from(text, 'utf8'), createPrivateKey(privatePem)).toString('base64');

export function verifyText(text: string, signature: string, publicPem: string): boolean {
  try { return verify(null, Buffer.from(text, 'utf8'), createPublicKey(publicPem), Buffer.from(signature, 'base64')); } catch { return false; }
}

const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cents = (n: number) => Math.round(n * 100);

export function totalOf(payments: { amount: number; currency?: string }[]): string {
  const sum = money(payments.reduce((s, p) => s + cents(p.amount), 0) / 100);
  const ccy = [...new Set(payments.map((p) => p.currency ?? ''))];
  return ccy.length > 1 ? `${sum} (several currencies)` : ccy[0] ? `${sum} ${ccy[0]}` : sum;
}

/** The text the app signs: what was approved, by whom and when. People can read it; the signature covers every character. */
export function statementOf(r: Release, signedAt: string, fingerprint: string): string {
  return [
    'Payment Gate for Jira: file for the bank, signed',
    `Release: ${r.id}`,
    `File: ${r.format === 'csv' ? 'CSV' : 'SEPA pain.001'}, SHA-256 ${r.sha256}`,
    `Payments: ${r.payments.length}, total ${totalOf(r.payments)}`,
    ...r.payments.map((p) => `  Line ${p.line}: ${p.supplier}, ${maskIban(p.iban)}, ${money(p.amount)}${p.currency ? ` ${p.currency}` : ''}`),
    'Approved by two different people (Atlassian account ids, or demo personas):',
    ...r.approvals.map((a, i) => `  ${i + 1}. ${a.by} at ${a.at}`),
    'At the second approval the gate checked every line again: all PAY.',
    `Signed by the app at ${signedAt} with its key Ed25519 ${fingerprint}.`,
  ].join('\n');
}

/** What to keep next to the bank file: the statement, its signature and the public key, so anyone can check it. */
export const signatureFile = (r: Release) => [
  '-----BEGIN PAYMENT GATE STATEMENT-----', r.statement ?? '', '-----END PAYMENT GATE STATEMENT-----',
  '-----BEGIN ED25519 SIGNATURE (BASE64)-----', r.signature ?? '', '-----END ED25519 SIGNATURE (BASE64)-----',
  (r.publicPem ?? '').trim(),
].join('\n');

const sameName = (a?: string, b?: string) => (a ?? '').trim() === (b ?? '').trim();

/** What changed, line by line, between the payments that were signed and the ones in a file. */
export function paymentChanges(signed: ReleasePayment[], lines: FileLine[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < Math.max(signed.length, lines.length); i++) {
    const a = signed[i];
    const f = lines[i];
    if (!f) { out.push(`Line ${a.line} of the signed file (${a.supplier}) is not in this file.`); continue; }
    if (!a) { out.push(`Line ${f.line}: a payment nobody approved: ${f.name ?? 'no name'}, ${maskIban(f.iban)}, ${money(f.amount)}.`); continue; }
    const who = `Line ${f.line} (${a.supplier})`;
    if (normalizeIban(f.iban) !== normalizeIban(a.iban)) {
      const alike = maskIban(f.iban) === maskIban(a.iban) ? ' At a glance it looks the same: same first and last characters.' : '';
      out.push(`${who}: the account is not the approved one: ${maskIban(f.iban)} instead of ${maskIban(a.iban)}.${alike}`);
    }
    if (cents(f.amount) !== cents(a.amount)) out.push(`${who}: the amount is ${money(f.amount)} instead of ${money(a.amount)}.`);
    if ((f.currency ?? '') !== (a.currency ?? '')) out.push(`${who}: the currency is ${f.currency ?? 'none'} instead of ${a.currency ?? 'none'}.`);
    if (!sameName(f.name, a.name)) out.push(`${who}: the name in the file is "${f.name ?? ''}" instead of "${a.name ?? ''}".`);
  }
  return out;
}

/** How many lines of a file still match a signed release (2 of: account, amount, name): which release a changed file came from. */
export function likeness(signed: ReleasePayment[], lines: FileLine[]): number {
  let n = 0;
  for (let i = 0; i < Math.min(signed.length, lines.length); i++) {
    const a = signed[i];
    const f = lines[i];
    const same = [normalizeIban(f.iban) === normalizeIban(a.iban), cents(f.amount) === cents(a.amount), sameName(f.name, a.name)];
    if (same.filter(Boolean).length >= 2) n++;
  }
  return n;
}

/** Demo only: the signed file with another account written into one payment, as malware or an insider would. */
export function withOtherAccount(text: string, payment: ReleasePayment, other: string): string | undefined {
  const iban = normalizeIban(payment.iban);
  for (const form of [iban, iban.replace(/(.{4})(?=.)/g, '$1 ')]) {
    const at = text.indexOf(form);
    if (at >= 0) return text.slice(0, at) + normalizeIban(other) + text.slice(at + form.length);
  }
  return undefined;
}
