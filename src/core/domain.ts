// Look-alike sender domains: the classic trick in supplier bank-change fraud
// (acme-supplies.com -> acme-suppl1es.com, acmesupplies.co, Cyrillic "а" for "a").
import { domainToUnicode } from 'node:url';

export function normalizeDomain(raw: string): string {
  let d = raw.trim().toLowerCase();
  const at = d.lastIndexOf('@');
  if (at >= 0) d = d.slice(at + 1);
  d = d.replace(/\.$/, '');
  if (d.startsWith('www.')) d = d.slice(4);
  return d;
}

// Characters that look the same to a busy person reading an email header.
const CONFUSABLE: Record<string, string> = {
  '0': 'o', '1': 'l', 'i': 'l', '|': 'l',
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'і': 'l', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd',
};

/** Visual skeleton: two domains with the same skeleton look identical at a glance. */
export function skeleton(domain: string): string {
  const unicode = domainToUnicode(normalizeDomain(domain)) || normalizeDomain(domain);
  let s = '';
  for (const ch of unicode) s += CONFUSABLE[ch] ?? ch;
  return s.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/-/g, '');
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

function splitDomain(d: string): { label: string; tld: string } {
  const parts = d.split('.');
  if (parts.length < 2) return { label: d, tld: '' };
  // Treat "co.uk"-style endings as one TLD.
  const two = parts.slice(-2).join('.');
  const compound = /^(co|com|org|net|gov|ac)\.[a-z]{2}$/.test(two) && parts.length >= 3;
  const tldParts = compound ? 2 : 1;
  return { label: parts[parts.length - 1 - tldParts], tld: parts.slice(-tldParts).join('.') };
}

export type DomainVerdict =
  | { kind: 'known'; matched: string }
  | { kind: 'lookalike'; matched: string; how: 'homoglyph' | 'edit' | 'tld_swap' | 'punycode' | 'cousin' }
  | { kind: 'unrelated' };

/**
 * Compares the sender's domain with the vendor's domains on file.
 * Subdomains of a known domain count as known (billing.acme.com for acme.com).
 */
export function classifySender(sender: string, knownDomains: string[]): DomainVerdict {
  const s = normalizeDomain(sender);
  const known = knownDomains.map(normalizeDomain);
  for (const k of known) {
    if (s === k || s.endsWith(`.${k}`)) return { kind: 'known', matched: k };
  }
  const sp = splitDomain(s);
  for (const k of known) {
    const kp = splitDomain(k);
    if (s.includes('xn--') && skeleton(s) === skeleton(k)) return { kind: 'lookalike', matched: k, how: 'punycode' };
    if (skeleton(s) === skeleton(k)) return { kind: 'lookalike', matched: k, how: 'homoglyph' };
    if (sp.label === kp.label && sp.tld !== kp.tld) return { kind: 'lookalike', matched: k, how: 'tld_swap' };
    const a = sp.label.replace(/-/g, '');
    const b = kp.label.replace(/-/g, '');
    const dist = levenshtein(a, b);
    if (b.length >= 5 && dist > 0 && dist <= 2) return { kind: 'lookalike', matched: k, how: 'edit' };
    // "Cousin" domains add a word to the real name: acme-supplies-billing, acmesupplies-payments.
    if (b.length >= 5 && a !== b && a.includes(b)) return { kind: 'lookalike', matched: k, how: 'cousin' };
  }
  return { kind: 'unrelated' };
}
