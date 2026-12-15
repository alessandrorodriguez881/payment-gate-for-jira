// Supplier master import from an ERP export (CSV). The import is where the gate is easiest to
// bypass: a "re-import" that quietly swaps a bank account, a phone number or an email domain is the
// same attack as a fake bank-detail request. So the rule is simple:
//  - a NEW supplier is created from the file (the ERP is the source of truth at onboarding), but
//    only if its IBAN passes the checksum and it has a phone number for the call-back;
//  - an EXISTING supplier only gets its name updated. A different IBAN, phone or domain list is
//    never applied, only reported: a new account goes through the gate as a verified bank-detail
//    change, and the app never changes a phone number or an email domain on file. A new phone or
//    domain in the file still counts: it is the warning sign of a recent contact change (15-dec).
import { checkIban, normalizeIban } from './iban';
import { normalizeDomain } from './domain';
import type { Vendor } from './gate';

/**
 * Header names seen in ERP exports (English, Spanish, SAP field names), compared as headerKey gives
 * them. In each list the more specific names go first: columnOf picks by this order.
 */
const ALIASES: Record<keyof Omit<Vendor, 'contactChangedAt' | 'contactChangeNote'>, string[]> = {
  id: ['supplierid', 'vendorid', 'suppliercode', 'vendorcode', 'suppliernumber', 'vendornumber', 'lifnr', 'codproveedor', 'codigoproveedor', 'vendor', 'supplier', 'proveedor', 'id'],
  name: ['suppliername', 'vendorname', 'companyname', 'legalname', 'razonsocial', 'name1', 'name', 'nombre', 'company'],
  country: ['country', 'countrycode', 'land1', 'pais', 'codpais'],
  domains: ['email', 'emails', 'emailaddress', 'contactemail', 'emaildomain', 'domains', 'domain', 'smtpaddr', 'correo', 'correoelectronico', 'dominio', 'mail'],
  verifiedIban: ['iban', 'supplieriban', 'vendoriban', 'verifiediban', 'ibancode', 'ibancuenta', 'bankaccount', 'account', 'cuenta'],
  phoneOnFile: ['phone', 'phonenumber', 'telephone', 'telephonenumber', 'phoneonfile', 'telf1', 'telefono', 'tel', 'mobile'],
};

/** The column for a field: the first of its names (most specific first) that the header has; -1 if none. */
export function columnOf(header: string[], names: readonly string[]): number {
  for (const name of names) {
    const i = header.indexOf(name);
    if (i >= 0) return i;
  }
  return -1;
}

/**
 * A column header as the aliases are written: lower case, no accents, no spaces, dashes, underscores,
 * dots or colons, and no unit (6-dec): "Amount (EUR)", "Importe [EUR]", "Betrag in EUR" and SAP's
 * "Amount in LC" all read as the amount. An export's own wording must not make a file unreadable.
 */
export const headerKey = (h: string) => h.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\([^)]*\)|\[[^\]]*\]/g, '').replace(/[\s_\-.:]/g, '').replace(/(in)?(eur|usd|gbp|chf|lc|fc|€|\$|£)$/, '');

/** The separator of a CSV file: whichever of ; tab , splits its first line (the header) into the most cells. */
export function csvSeparator(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  return [';', '\t', ','].map((s) => [s, firstLine.split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
}

/** RFC 4180-style parser: quoted fields, doubled quotes, CRLF; the separator (, ; or tab) is detected from the header. */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^﻿/, '');
  const sep = csvSeparator(clean);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c === '"' && clean[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && clean[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

export interface ImportPlan {
  created: Vendor[];
  renamed: { id: string; from: string; to: string }[];
  /** Existing suppliers whose file row carries a different IBAN, phone or domains: never applied here. */
  needsVerifiedChange: { id: string; fields: string[] }[];
  rejected: { line: number; reason: string }[];
  unchanged: number;
  /**
   * Existing suppliers whose file row brings a different phone or new email domains in a way the last
   * import did not show (15-dec). `contact` says what is new, as a key to compare with the next import
   * ('' when the file brings nothing new again). Nothing is applied: the handler dates a new difference
   * as a recent contact change, a warning sign for 30 days (§2.5).
   */
  contactSeen: { id: string; fields: string[]; contact: string }[];
}

const domainsOf = (cell: string): string[] =>
  [...new Set(cell.split(/[\s,;|]+/).filter(Boolean).map((x) => normalizeDomain(x.includes('@') ? x.split('@').pop()! : x)).filter((d) => d.includes('.')))];

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
// "0049 30 …" and "+49 30 …" are the same number: only the digits count, without a leading 00.
const digits = (p: string) => p.replace(/\D/g, '').replace(/^00/, '');

/**
 * What a file row brings that is not on file: a different phone number or email domains the supplier
 * does not have (15-dec). A domain missing from the file is no new way to reach anyone, so it is left out.
 */
function contactDiff(phone: string, domains: string[], old: Vendor): { fields: string[]; contact: string } {
  const newPhone = digits(phone) && digits(phone) !== digits(old.phoneOnFile) ? digits(phone) : '';
  const added = domains.filter((d) => !old.domains.includes(d)).sort();
  return {
    fields: [newPhone && 'phone on file', added.length > 0 && 'email domains'].filter((f): f is string => Boolean(f)),
    contact: [newPhone && `phone:${newPhone}`, added.length > 0 && `domains:${added.join(',')}`].filter(Boolean).join('|'),
  };
}

/** Pure: what an import would do. Nothing is written; the handler applies `created` and `renamed` only. */
/**
 * claimed: accounts already spoken for (another supplier's verified account, the new account of an open
 * change, an account rejected as fraud), with the reason. A new supplier with one of them is refused:
 * otherwise a re-import could make a held or rejected fraud account payable (fresh-eyes review, 21-nov).
 * lastSeen: for each supplier, the contact key the last import showed (`contactSeen`), if any.
 */
export function planImport(csv: string, existing: Vendor[], claimed: Map<string, string> = new Map(), lastSeen: Map<string, string> = new Map()): ImportPlan {
  const plan: ImportPlan = { created: [], renamed: [], needsVerifiedChange: [], rejected: [], unchanged: 0, contactSeen: [] };
  const rows = parseCsv(csv);
  if (rows.length < 2) {
    plan.rejected.push({ line: 1, reason: 'The file needs a header row and at least one supplier.' });
    return plan;
  }
  const header = rows[0].map(headerKey);
  const col = {} as Record<keyof typeof ALIASES, number>;
  for (const field of Object.keys(ALIASES) as (keyof typeof ALIASES)[]) {
    col[field] = columnOf(header, ALIASES[field]);
  }
  const missingCols = (Object.keys(col) as (keyof typeof ALIASES)[]).filter((f) => col[f] < 0);
  if (missingCols.length > 0) {
    plan.rejected.push({ line: 1, reason: `Missing column(s): ${missingCols.join(', ')}. Expected headers like: supplier id, name, country, email, iban, phone.` });
    return plan;
  }
  const byId = new Map(existing.map((v) => [v.id, v]));
  const seen = new Set<string>();

  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const cell = (f: keyof typeof ALIASES) => (r[col[f]] ?? '').trim();
    const id = cell('id');
    if (!id) return plan.rejected.push({ line, reason: 'No supplier ID.' });
    // The ID becomes part of a Forge storage key: letters, digits and : . _ # - only.
    if (!/^[A-Za-z0-9:._#-]{1,64}$/.test(id)) return plan.rejected.push({ line, reason: `Supplier ID "${id}" can only use letters, digits and : . _ # - (up to 64).` });
    if (seen.has(id)) return plan.rejected.push({ line, reason: `Supplier ${id} appears twice in the file.` });
    seen.add(id);

    const iban = checkIban(cell('verifiedIban'));
    const phone = cell('phoneOnFile');
    const domains = domainsOf(cell('domains'));
    const country = cell('country').toUpperCase();
    const name = cell('name') || id;

    const old = byId.get(id);
    if (old) {
      const fields: string[] = [];
      if (normalizeIban(cell('verifiedIban')) !== normalizeIban(old.verifiedIban)) fields.push('bank account');
      // An empty cell is no new phone or domain (an export without them), so it is not reported.
      if (digits(phone) && digits(phone) !== digits(old.phoneOnFile)) fields.push('phone on file');
      if (domains.length > 0 && !sameSet(domains, old.domains)) fields.push('email domains');
      if (fields.length > 0) plan.needsVerifiedChange.push({ id, fields });
      const seen = contactDiff(phone, domains, old);
      if (seen.contact !== (lastSeen.get(id) ?? '')) plan.contactSeen.push({ id, ...seen });
      if (name !== old.name) plan.renamed.push({ id, from: old.name, to: name });
      else if (fields.length === 0) plan.unchanged++;
      return;
    }
    if (!iban.ok) return plan.rejected.push({ line, reason: `Supplier ${id}: the IBAN fails the ${iban.reason} check.` });
    const taken = claimed.get(iban.iban) ?? (existing.some((v) => normalizeIban(v.verifiedIban) === iban.iban) ? 'it is already the account of another supplier' : undefined);
    if (taken) return plan.rejected.push({ line, reason: `Supplier ${id}: not created, because ${taken}.` });
    if (!/^[A-Z]{2}$/.test(country)) return plan.rejected.push({ line, reason: `Supplier ${id}: country must be a 2-letter code (got "${country}").` });
    if (digits(phone).length < 6) return plan.rejected.push({ line, reason: `Supplier ${id}: no phone number on file, so a call-back would be impossible.` });
    if (domains.length === 0) return plan.rejected.push({ line, reason: `Supplier ${id}: no email or domain, so the sender of a request could not be checked.` });
    plan.created.push({ id, name, country, domains, verifiedIban: iban.iban, phoneOnFile: phone });
  });
  return plan;
}
