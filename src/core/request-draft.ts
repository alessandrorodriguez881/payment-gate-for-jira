// A bank-detail change that arrived as an ordinary ticket (8-dec; mid-term jury: "it only sees what
// enters through its own form"). An email to the service desk, or a ticket someone opened by hand,
// becomes a draft of the app's form: the supplier, the new IBAN, who sent it, the phone in it and the
// text. It is only a draft: a person checks every field and logs it, and nothing is held on a guess.
import { checkIban, normalizeIban } from './iban';
import { classifySender } from './domain';
import type { Vendor } from './gate';

export interface RequestDraft {
  vendorId?: string;        // set only when exactly one supplier fits
  supplierWhy?: string;     // how the supplier was found (or why none was picked), for the person checking
  newIban?: string;         // the first valid IBAN in the text that is not an account on file
  senderEmail?: string;
  phoneInRequest?: string;
  message: string;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const FROM = /\bfrom\s*:\s*[^\n@]*?([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i;
// International numbers only (+…): digits inside an IBAN never start with "+".
const PHONE = /(?:^|[^\w+])(\+\d[\d\s().-]{6,18}\d)/;
// Legal forms and the demo label do not identify a supplier: "Luma Print S.r.l. (demo)" is "Luma Print".
const LEGAL = /\s*\((demo)\)|,?\s+\b(s\.?\s?l\.?\s?u?|s\.?\s?a\.?|s\.?r\.?l\.?|s\.?p\.?a\.?|gmbh|ag|ltd|limited|inc|llc|b\.?v\.?|n\.?v\.?|sas|sarl|plc)\.?$/i;

/** The valid IBANs in a text, in order, as written with or without spaces between the groups. */
export function ibansIn(text: string): string[] {
  const tokens = text.split(/[\s ]+/).map((t) => t.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!/^[A-Za-z]{2}[0-9]{2}/.test(tokens[i])) continue;
    let joined = '';
    let best: { iban: string; last: number } | undefined;
    for (let j = i; j < tokens.length && joined.length < 34; j++) {
      if (!/^[A-Za-z0-9-]+$/.test(tokens[j])) break;
      joined += tokens[j].replace(/-/g, '');
      if (joined.length >= 15 && checkIban(joined).ok) best = { iban: normalizeIban(joined), last: j };
    }
    if (best) { out.push(best.iban); i = best.last; }
  }
  return out;
}

const coreName = (name: string) => {
  let n = name.trim();
  for (let k = 0; k < 3; k++) n = n.replace(LEGAL, '').trim();
  return n;
};
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The draft of the form for a ticket's text (its summary and description). */
export function draftFromText(text: string, vendors: Vendor[]): RequestDraft {
  const message = text.trim().slice(0, 2000);
  const senderEmail = (FROM.exec(text)?.[1] ?? EMAIL.exec(text)?.[0])?.toLowerCase();
  const phoneInRequest = PHONE.exec(text)?.[1]?.trim();
  const found = ibansIn(text);
  const onFile = new Map(vendors.map((v) => [normalizeIban(v.verifiedIban), v]));
  const newIban = found.find((x) => !onFile.has(x));

  // Each way a supplier can be recognised, with the words the person will read.
  const why = new Map<string, string[]>();
  const add = (v: Vendor, reason: string) => why.set(v.id, [...(why.get(v.id) ?? []), reason]);
  for (const v of vendors) {
    const name = coreName(v.name);
    if (name.length >= 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${escape(name)}($|[^\\p{L}\\p{N}])`, 'iu').test(text)) add(v, `the text names ${name}`);
    if (senderEmail) {
      const s = classifySender(senderEmail, v.domains);
      if (s.kind === 'known') add(v, `it was sent from ${v.name}'s domain on file`);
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
  return { vendorId, supplierWhy, newIban, senderEmail, phoneInRequest, message };
}
