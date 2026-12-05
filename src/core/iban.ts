// IBAN checks: structure, length per country and the ISO 13616 mod-97 checksum.
// Pure functions, no dependencies, so they run the same in Forge and in local tests.

// Official IBAN lengths (SWIFT IBAN registry) for the countries used in the demo data
// plus the main SEPA countries. Unknown countries are reported, not guessed.
const IBAN_LENGTH: Record<string, number> = {
  AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24,
  FI: 18, FR: 27, GB: 22, GR: 27, HR: 21, HU: 28, IE: 22, IT: 27, LT: 20, LU: 20,
  LV: 21, MT: 31, NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24,
};

export type IbanCheck =
  | { ok: true; iban: string; country: string }
  | { ok: false; iban: string; country: string | null; reason: 'format' | 'unknown_country' | 'length' | 'checksum' };

// Spaces, dashes, dots and invisible characters are separators, so "LT12.9999…" or a zero-width
// space never hides a rejected account (fresh-eyes review, 24-nov). Other symbols stay, so a malformed
// account is still reported as malformed.
export function normalizeIban(raw: string): string {
  return raw.replace(/[\s\-.\u200B-\u200D\u2060\uFEFF]/g, '').toUpperCase();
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

export function ibanCountry(raw: string): string | null {
  const iban = normalizeIban(raw);
  return /^[A-Z]{2}/.test(iban) ? iban.slice(0, 2) : null;
}

/** Last 4 characters only: what the UI and the agents may show. */
export function maskIban(raw: string): string {
  const iban = normalizeIban(raw);
  return iban.length <= 4 ? iban : `${iban.slice(0, 2)}•• •••• ${iban.slice(-4)}`;
}
