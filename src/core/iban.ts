// IBAN checks: structure, length per country and the ISO 13616 mod-97 checksum.
// Pure functions, no dependencies, so they run the same in Forge and in local tests.

// Official IBAN lengths (SWIFT IBAN registry) for the countries used in the demo data
// and every SEPA country. Unknown countries are reported, not guessed.
const IBAN_LENGTH: Record<string, number> = {
  AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24,
  FI: 18, FR: 27, GB: 22, GR: 27, HR: 21, HU: 28, IE: 22, IT: 27, LT: 20, LU: 20,
  LV: 21, MT: 31, NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24,
  // The rest of SEPA (12-dec; execution review: a valid IBAN from Monaco was reported as a fake).
  AD: 24, GI: 23, IS: 26, LI: 21, MC: 27, SM: 27, VA: 22,
};

export type IbanCheck =
  | { ok: true; iban: string; country: string }
  | { ok: false; iban: string; country: string | null; reason: 'format' | 'unknown_country' | 'length' | 'checksum' };

// Spaces, dashes, dots and invisible characters are separators, so "LT12.9999…" or a zero-width
// space never hides a rejected account (fresh-eyes review, 24-nov). Other symbols stay, so a malformed
// account is still reported as malformed.
export function normalizeIban(raw: string): string {
  // A leading "IBAN" or "IBAN:" is a label, not part of the account (12-dec). No country code is "IB".
  return raw.replace(/[\s\-.\u200B-\u200D\u2060\uFEFF]/g, '').toUpperCase().replace(/^IBAN:?/, '');
}

/**
 * The first character of a typed account that people do not type in one (6-dec): anything but plain
 * letters, digits, spaces, dashes and dots. An invisible character, or a look-alike such as a Cyrillic
 * "І", a dotless "ı" or a full-width "０", can make the account a bank reads differ from the one the gate
 * checked (normalizeIban drops or upper-cases some of them), so the gate never clears it. Spaces, tabs
 * and line breaks around the account do not count. Says what it is, for a person; undefined when there
 * is none.
 */
export function oddAccountCharacter(raw: string): string | undefined {
  for (const ch of raw.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '')) {
    if (/[A-Za-z0-9\-.\p{Zs}]/u.test(ch)) continue;
    const code = `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
    if (/[\p{C}\p{Zl}\p{Zp}]/u.test(ch)) return `an invisible character (${code})`;
    if (/\p{M}/u.test(ch)) return `an accent mark (${code})`;
    if (/[\p{L}\p{N}]/u.test(ch)) return `"${ch}" (${code}), which only looks like a plain letter or digit`;
    return `"${ch}" (${code})`;
  }
  return undefined;
}

/** Why the gate blocks an account with such a character; undefined when the account has none. */
export function oddAccountReason(raw: string): string | undefined {
  const odd = oddAccountCharacter(raw);
  return odd && `The account contains ${odd}. The gate only clears an account written in plain letters and digits (spaces, dashes and dots are fine): type it again by hand.`;
}

function mod97(digits: string): number {
  // Process in chunks so we never exceed Number precision.
  let remainder = 0;
  for (let i = 0; i < digits.length; i += 7) {
    remainder = Number(String(remainder) + digits.slice(i, i + 7)) % 97;
  }
  return remainder;
}

/** What is wrong with an IBAN, for a person (12-dec: the panel showed the internal code "unknown_country"). */
export function ibanProblem(c: IbanCheck): string {
  if (c.ok) return '';
  if (c.reason === 'format') return 'New IBAN is not written like an IBAN (two letters, two check digits, then the account): likely a typo or a fake.';
  if (c.reason === 'unknown_country') return `New IBAN starts with "${c.country}", a country the gate has no IBAN rules for, so it cannot be checked: treat it as a typo or a fake until the bank confirms it.`;
  if (c.reason === 'length') return `New IBAN has ${c.iban.length} characters, but a ${c.country} IBAN has ${IBAN_LENGTH[c.country ?? '']}: likely a typo or a fake.`;
  return 'New IBAN fails its check digits (mod 97): likely a typo or a fake.';
}

export function checkIban(raw: string): IbanCheck {
  const iban = normalizeIban(raw);
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{8,30}$/.test(iban)) {
    return { ok: false, iban, country: null, reason: 'format' };
  }
  const country = iban.slice(0, 2);
  const expected = IBAN_LENGTH[country];
  if (expected === undefined) return { ok: false, iban, country, reason: 'unknown_country' };
  if (iban.length !== expected) return { ok: false, iban, country, reason: 'length' };
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  const digits = rearranged.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  if (mod97(digits) !== 1) return { ok: false, iban, country, reason: 'checksum' };
  return { ok: true, iban, country };
}

/** Builds a synthetic IBAN with correct check digits (demo data only, never real accounts). */
export function makeIban(country: string, bban: string): string {
  const digits = (bban + country + '00').toUpperCase().replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  const check = String(98 - mod97(digits)).padStart(2, '0');
  return `${country}${check}${bban}`.toUpperCase();
}

/** How long an IBAN of this country is; undefined for a country the gate has no IBAN rules for. */
export const ibanLength = (country: string): number | undefined => IBAN_LENGTH[country.toUpperCase()];

export function ibanCountry(raw: string): string | null {
  const iban = normalizeIban(raw);
  return /^[A-Z]{2}/.test(iban) ? iban.slice(0, 2) : null;
}

/** Last 4 characters only: what the UI and the agents may show. */
export function maskIban(raw: string): string {
  const iban = normalizeIban(raw);
  return iban.length <= 4 ? iban : `${iban.slice(0, 2)}•• •••• ${iban.slice(-4)}`;
}

/**
 * Text the app did not write but quotes in a Jira comment, such as a name or a cell from a bank's export
 * (11-dec), with every account in it masked as maskIban does. Invisible characters, which could split an
 * account, are dropped first, and full-width characters read as plain ones. Errs on the side of masking:
 * a reference that only looks like an account is masked too.
 */
export function maskAccountsIn(text: string): string {
  const s = text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\p{Cc}/gu, ' ');
  let out = '';
  let done = 0;
  for (let i = 0; i < s.length; i++) {
    const end = accountEnd(s, i);
    if (end === undefined) continue;
    out += s.slice(done, i) + maskIban(s.slice(i, end));
    done = end;
    i = end - 1;
  }
  return out + s.slice(done);
}

/**
 * Where the account that starts at s[i] ends, if one does there. Either an IBAN: two letters and two
 * digits together, then letters and digits with spaces, dashes or dots between them, at least 12
 * characters and 8 digits (every IBAN has more), ending at that country's length when the table knows
 * it, so the next word or account is not swallowed. Or at least 10 digits with spaces or dashes between
 * them, as an IBAN written with its country apart. Words, amounts ("125,000.00") and dates are neither.
 */
function accountEnd(s: string, i: number): number | undefined {
  const iban = /^[A-Za-z]{2}\d{2}/.test(s.slice(i, i + 4));
  if (!iban && !/\d/.test(s[i])) return undefined;
  const take = iban ? /[A-Za-z0-9]/ : /\d/;
  const sep = iban ? /[\s.-]/ : /[\s-]/;
  const max = iban ? IBAN_LENGTH[s.slice(i, i + 2).toUpperCase()] ?? 34 : Infinity;
  let n = 0;
  let digits = 0;
  let end = i;
  for (let j = i; j < s.length && n < max;) {
    if (take.test(s[j])) {
      n++;
      if (/\d/.test(s[j])) digits++;
      end = ++j;
      continue;
    }
    let k = j;
    while (k < s.length && sep.test(s[k])) k++;
    if (k === j || k >= s.length || !take.test(s[k])) break;
    j = k;
  }
  return (iban ? n >= 12 && digits >= 8 : digits >= 10) ? end : undefined;
}
