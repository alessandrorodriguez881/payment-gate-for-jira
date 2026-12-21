// A bank-detail change that arrived as an ordinary ticket (8-dec; mid-term AI review: "it only sees what
// enters through its own form"). An email to the service desk, or a ticket someone opened by hand,
// becomes a draft of the app's form: the supplier, the new IBAN, who sent it, the phone in it and the
// text. It is only a draft: a person checks every field and logs it, and nothing is held on a guess.
import { checkIban, ibanLength, normalizeIban } from './iban';
import { classifySender } from './domain';
import type { Vendor } from './gate';

export interface RequestDraft {
  vendorId?: string;        // set only when exactly one supplier fits
  supplierWhy?: string;     // how the supplier was found (or why none was picked), for the person checking
  newIban?: string;         // the one valid IBAN in the text that is not an account on file
  otherIbans?: string[];    // several accounts not on file: none is guessed, the person picks (second review, 10-dec)
  senderEmail?: string;     // only from the "From:" line of a forwarded email, the address in < > (10-dec reviews)
  senderWhy: string;        // where the sender came from, or why the person must type it
  phoneInRequest?: string;
  message: string;
}

// The "From:" line at the start of a line ("De:", "Von:", "Van:" and "Da:" in other mail clients).
// An address anywhere else in the text, such as a signature, is not the sender: a fraudster copies the
// real supplier's signature, and taking it would hide the look-alike domain. The line counts only in a
// forwarded email: in a reply, the "From:" in the text is the quoted earlier email (often the real
// supplier's), not the one that reached you. And on the line, the address in < > is the real one: the
// name before it can show another address, a common trick (second review, 10-dec).
const FROM_LINE = /^[ \t>]*(?:from|de|von|van|da)[ \t]*:(.*)$/im;
const FORWARD_MARK = /^[ \t>-]*(?:forwarded message|begin forwarded message|mensaje reenviado|message transf[ée]r[ée]|weitergeleitete nachricht|messaggio inoltrato|doorgestuurd bericht)/im;
const FORWARD_SUBJECT = /^\s*(?:fwd?|tr|wg|rv|enc)\s*:/i;   // the summary is the first line of the text
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const ANGLE = /<\s*([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\s*>/;
const SENDER_TYPE = 'type the address the email came from (in a service desk, the customer who raised it).';

/** The sender of a forwarded email, from its "From:" line, and the words the person checking will read. */
function senderOf(text: string): { email?: string; why: string } {
  const mark = FORWARD_MARK.exec(text);
  const from = FROM_LINE.exec(mark ? text.slice(mark.index) : text);
  if (!from) return { why: `This ticket has no "From:" line: ${SENDER_TYPE} An address in the text, such as a signature, can be copied by a fraudster.` };
  if (!mark && !FORWARD_SUBJECT.test(text)) {
    return { why: `The "From:" line in this ticket is not in a forwarded email, so it may belong to an earlier, quoted email: ${SENDER_TYPE}` };
  }
  const all = [...new Set((from[1].match(EMAIL) ?? []).map((e) => e.toLowerCase()))];
  const email = ANGLE.exec(from[1])?.[1]?.toLowerCase() ?? (all.length === 1 ? all[0] : undefined);
  if (!email) return { why: `The "From:" line shows more than one address: ${SENDER_TYPE}` };
  const shown = all.find((e) => e !== email);
  return {
    email,
    why: 'Read from the "From:" line of the forwarded email: check it against the email itself, because the text of a ticket can be faked.'
      + (shown ? ` Its name shows another address (${shown}), a common trick: the real one is in < >.` : ''),
  };
}
// International numbers only (+…): digits inside an IBAN never start with "+". On one line only.
const PHONE = /(?:^|[^\w+])(\+\d[\d \t ().-]{6,18}\d)/;
// Legal forms and the demo label do not identify a supplier: "Luma Print S.r.l. (demo)" is "Luma Print".
const LEGAL = /\s*\((demo)\)|,?\s+\b(s\.?\s?l\.?\s?u?|s\.?\s?a\.?|s\.?r\.?l\.?|s\.?p\.?a\.?|gmbh|ag|ltd|limited|inc|llc|b\.?v\.?|n\.?v\.?|sas|sarl|plc)\.?$/i;

/** The words of a text without the punctuation around them, as the IBAN readers see it. */
const tokensOf = (text: string) => text.split(/[\s ]+/).map((t) => t.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')).filter(Boolean);

/**
 * A word where an IBAN can start, without its hyphens: the whole account, or its first 4 characters (the
 * country and the check digits) with the rest in the next words. A VAT ID such as DE123456789 or
 * BE0123456789 followed by more words is neither, however the characters add up (18-dec review).
 */
const ibanHead = (token: string) => (/^[A-Za-z]{2}[0-9]{2}[A-Za-z0-9-]*$/.test(token) ? token.replace(/-/g, '') : undefined);

/** The valid IBANs in a text, in order, as written with or without spaces between the groups. */
export function ibansIn(text: string): string[] {
  const tokens = tokensOf(text);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const head = ibanHead(tokens[i]);
    if (!head) continue;
    let joined = head;
    let best = joined.length >= 15 && checkIban(joined).ok ? { iban: normalizeIban(joined), last: i } : undefined;
    // The next words belong to the same account only after its first 4 characters.
    for (let j = i + 1; head.length === 4 && j < tokens.length && joined.length < 34; j++) {
      if (!/^[A-Za-z0-9-]+$/.test(tokens[j])) break;
      joined += tokens[j].replace(/-/g, '');
      if (joined.length >= 15 && checkIban(joined).ok) best = { iban: normalizeIban(joined), last: j };
    }
    if (best) { out.push(best.iban); i = best.last; }
  }
  return out;
}

/**
 * Accounts written like an IBAN of a country the gate knows, at that country's length, that fail the
 * check digits (18-dec): a typo, or an account made up to try the app. ibansIn leaves them out, since no
 * bank would take them, and the panel said only that it had nothing to log; now it can say why. In
 * order, normalized; never an account ibansIn finds.
 */
export function badIbansIn(text: string): string[] {
  const valid = new Set(ibansIn(text));
  const tokens = tokensOf(text);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const head = ibanHead(tokens[i]);
    const want = head ? ibanLength(head.slice(0, 2)) : undefined;
    if (!head || !want) continue;
    // No check digits to lean on here, so only the way banks print one: in one piece, or the first 4
    // characters and then groups of 1 to 4, up to the country's length.
    let joined = head;
    let last = i;
    for (let j = i + 1; head.length === 4 && j < tokens.length && joined.length < want && /^[A-Za-z0-9]{1,4}$/.test(tokens[j]); j++) {
      joined += tokens[j];
      last = j;
    }
    if (joined.length !== want) continue;
    const iban = normalizeIban(joined);
    if (!valid.has(iban) && !checkIban(iban).ok && !out.includes(iban)) { out.push(iban); i = last; }
  }
  return out;
}

export const coreName = (name: string) => {
  let n = name.trim();
  for (let k = 0; k < 3; k++) n = n.replace(LEGAL, '').trim();
  return n;
};
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The draft of the form for a ticket's text (its summary and description). */
export function draftFromText(text: string, vendors: Vendor[]): RequestDraft {
  const message = text.trim().slice(0, 2000);
  const { email: senderEmail, why: senderWhy } = senderOf(text);
  const phoneInRequest = PHONE.exec(text)?.[1]?.trim();
  const found = ibansIn(text);
  const onFile = new Map(vendors.map((v) => [normalizeIban(v.verifiedIban), v]));
  // Exactly one account that is not on file is filled in. With several (one per currency, or a decoy
  // next to the real one) none is guessed: the draft lists them and the person picks (second review:
  // dropping the draft made the ticket silent, 10-dec).
  const unknown = [...new Set(found.filter((x) => !onFile.has(x)))];
  const newIban = unknown.length === 1 ? unknown[0] : undefined;
  const otherIbans = unknown.length > 1 ? unknown.slice(0, 5) : undefined;

  // Each way a supplier can be recognised, with the words the person will read.
  const why = new Map<string, string[]>();
  const add = (v: Vendor, reason: string) => why.set(v.id, [...(why.get(v.id) ?? []), reason]);
  for (const v of vendors) {
    const name = coreName(v.name);
    if (name.length >= 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${escape(name)}($|[^\\p{L}\\p{N}])`, 'iu').test(text)) add(v, `the text names ${name}`);
    if (senderEmail) {
      const s = classifySender(senderEmail, v.domains);
      if (s.kind === 'known') add(v, `the "From:" line gives ${v.name}'s domain on file`);
      if (s.kind === 'lookalike') add(v, `the sender's domain looks like ${v.name}'s (${s.matched})`);
    }
  }
  for (const x of found) {
    const v = onFile.get(x);
    if (v) add(v, `the text gives ${v.name}'s account on file`);
  }

  let vendorId: string | undefined;
  let supplierWhy: string | undefined;
  const ids = [...why.keys()];
  const strong = ids.filter((id) => why.get(id)!.length > 1);
  const pick = ids.length === 1 ? ids[0] : strong.length === 1 ? strong[0] : undefined;
  if (pick) {
    vendorId = pick;
    supplierWhy = `Proposed because ${why.get(pick)!.join(', and ')}. Check it.`;
  } else if (ids.length > 1) {
    supplierWhy = `Several suppliers fit (${ids.map((id) => vendors.find((v) => v.id === id)!.name).join(', ')}): pick the right one.`;
  } else {
    supplierWhy = 'No supplier on file fits the text: pick the supplier yourself.';
  }
  return { vendorId, supplierWhy, newIban, otherIbans, senderEmail, senderWhy, phoneInRequest, message };
}
