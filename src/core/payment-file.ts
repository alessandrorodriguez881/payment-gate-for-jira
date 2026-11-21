// The payment file an ERP sends to the bank, checked by the gate before it goes: "before you upload
// the file to the bank, pass it through the gate". Two formats:
//  - CSV (supplier id optional, IBAN, amount, currency), with English, Spanish, German and SAP headers;
//  - SEPA credit transfer "pain.001" XML (the standard bank file), read without an XML library: only
//    the creditor name, the creditor IBAN and the instructed amount of each transaction are used.
// A line without a supplier id is matched to the supplier master by its IBAN (the verified account,
// the new account of an open change, or a rejected account). An IBAN no supplier has stays unmatched,
// and the gate blocks it. Amounts that could be read two ways ("1.250", "1,250") are rejected.
import { normalizeIban } from './iban';
import { parseCsv } from './supplier-import';
import type { RunLine, VendorState } from './gate';

export interface FileLine extends RunLine { line: number; name?: string }
export interface PaymentFile { format: 'csv' | 'pain.001'; lines: FileLine[]; rejected: { line: number; reason: string }[] }

const MAX_LINES = 500;

const ALIASES = {
  id: ['supplierid', 'vendorid', 'vendor', 'supplier', 'id', 'lifnr', 'proveedor', 'codproveedor', 'lieferant', 'kreditor'],
  iban: ['iban', 'bankaccount', 'account', 'cuenta', 'creditoriban', 'konto'],
  amount: ['amount', 'importe', 'betrag', 'wrbtr', 'amt', 'total', 'monto', 'instdamt'],
  currency: ['currency', 'ccy', 'moneda', 'divisa', 'waers', 'wahrung', 'wahrungsschlussel'],
  name: ['name', 'suppliername', 'vendorname', 'creditor', 'creditorname', 'nombre', 'beneficiario'],
} as const;

const key = (h: string) => h.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[\s_\-.]/g, '');

/**
 * Reads an amount written by a person or an ERP. Returns undefined when it is not a positive number
 * with at most 2 decimals, or when it is ambiguous: a single separator followed by exactly 3 digits
 * ("1.250" is 1250 in Spain and 1.25 in the UK). A payment gate must not guess.
 */
export function parseAmount(raw: string): number | undefined {
  const s = raw.replace(/[\s ']/g, '').replace(/^(EUR|USD|GBP|CHF|€|\$|£)/i, '').replace(/(EUR|USD|GBP|CHF|€|\$|£)$/i, '');
  if (!/^\d[\d.,]*$/.test(s)) return undefined;
  const dots = (s.match(/\./g) ?? []).length;
  const commas = (s.match(/,/g) ?? []).length;
  let normalized: string;
  if (dots && commas) {
    const dec = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
    const thou = dec === '.' ? ',' : '.';
    const [int, frac, extra] = s.split(dec);
    const groups = int.split(thou);
    if (extra !== undefined || groups[0].length < 1 || groups[0].length > 3 || !groups.slice(1).every((g) => g.length === 3)) return undefined;
    normalized = `${groups.join('')}.${frac}`;
  } else if (dots + commas === 1) {
    const sep = dots ? '.' : ',';
    const [int, frac] = s.split(sep);
    if (frac.length === 3) return undefined; // ambiguous: thousands or decimals
    normalized = `${int}.${frac}`;
  } else if (dots + commas > 1) {
    const sep = dots ? '.' : ',';
    const groups = s.split(sep);
    if (groups[0].length < 1 || groups[0].length > 3 || !groups.slice(1).every((g) => g.length === 3)) return undefined;
    normalized = groups.join('');
  } else normalized = s;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return undefined;
  const n = Number(normalized);
  return n > 0 && Number.isFinite(n) ? n : undefined;
}

/** pain.001 XML: one line per CdtTrfTxInf (credit transfer transaction). */
function parsePain001(xml: string): PaymentFile {
  const out: PaymentFile = { format: 'pain.001', lines: [], rejected: [] };
  // A bank's XML parser ignores comments and processing instructions, and reads CDATA as text. Do the
  // same before looking for tags, so a decoy account hidden in one of them is never the one checked
  // (fresh-eyes review, 21-nov).
  const strip = (x: string) => x
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
  const count = (block: string, t: string) => (block.match(new RegExp(`<(?:\\w+:)?${t}[\\s>]`, 'g')) ?? []).length;
  const tag = (block: string, path: string[]): { text: string; attrs: string } | undefined => {
    let cur = block;
    let attrs = '';
    for (const t of path) {
      const m = cur.match(new RegExp(`<(?:\\w+:)?${t}(\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${t}>`));
      if (!m) return undefined;
      attrs = m[1] ?? '';
      cur = m[2];
    }
    return { text: cur.trim(), attrs };
  };
  const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const blocks = strip(xml).match(/<(?:\w+:)?CdtTrfTxInf[\s>][\s\S]*?<\/(?:\w+:)?CdtTrfTxInf>/g) ?? [];
  if (blocks.length === 0) out.rejected.push({ line: 1, reason: 'No credit transfer (CdtTrfTxInf) found in this pain.001 file.' });
  blocks.slice(0, MAX_LINES).forEach((b, i) => {
    const line = i + 1;
    // One transaction pays one account one amount: anything else is refused, never guessed.
    if (count(b, 'CdtrAcct') > 1 || count(b, 'IBAN') > 1) return out.rejected.push({ line, reason: `Transaction ${line}: more than one creditor account.` });
    if (count(b, 'Amt') > 1 || count(b, 'InstdAmt') > 1) return out.rejected.push({ line, reason: `Transaction ${line}: more than one amount.` });
    const iban = tag(b, ['CdtrAcct', 'Id', 'IBAN'])?.text;
    const amt = tag(b, ['Amt', 'InstdAmt']);
    const name = tag(b, ['Cdtr', 'Nm'])?.text;
    if (!iban) return out.rejected.push({ line, reason: `Transaction ${line}: no creditor IBAN.` });
    // pain.001 amounts always use a dot and up to 5 decimals in the schema; the gate accepts up to 2.
    const amount = amt && /^\d+(\.\d{1,2})?$/.test(amt.text) ? Number(amt.text) : undefined;
    if (!amount) return out.rejected.push({ line, reason: `Transaction ${line}: the amount "${amt?.text ?? ''}" is not a positive number with up to 2 decimals.` });
    const ccy = amt!.attrs.match(/Ccy="([A-Z]{3})"/)?.[1];
    out.lines.push({ line, vendorId: '', iban: normalizeIban(iban), amount, currency: ccy, name: name ? unescape(name) : undefined });
  });
  if (blocks.length > MAX_LINES) out.rejected.push({ line: MAX_LINES + 1, reason: `Only the first ${MAX_LINES} transactions are checked.` });
  return out;
}

function parseCsvFile(text: string): PaymentFile {
  const out: PaymentFile = { format: 'csv', lines: [], rejected: [] };
  const rows = parseCsv(text);
  if (rows.length < 2) {
    out.rejected.push({ line: 1, reason: 'The file needs a header row and at least one payment.' });
    return out;
  }
  const header = rows[0].map(key);
  const col = Object.fromEntries(Object.entries(ALIASES).map(([f, names]) => [f, header.findIndex((h) => (names as readonly string[]).includes(h))])) as Record<keyof typeof ALIASES, number>;
  const missing = (['iban', 'amount'] as const).filter((f) => col[f] < 0);
  if (missing.length) {
    out.rejected.push({ line: 1, reason: `Missing column(s): ${missing.join(', ')}. Expected headers like: supplier id, iban, amount, currency.` });
    return out;
  }
  rows.slice(1, MAX_LINES + 1).forEach((r, i) => {
    const line = i + 2;
    const cell = (f: keyof typeof ALIASES) => (col[f] >= 0 ? (r[col[f]] ?? '').trim() : '');
    const iban = normalizeIban(cell('iban'));
    if (!iban) return out.rejected.push({ line, reason: 'No IBAN.' });
    // The supplier id is looked up in Forge storage, whose keys allow only these characters.
    if (cell('id') && !/^[A-Za-z0-9:._#-]{1,64}$/.test(cell('id'))) return out.rejected.push({ line, reason: `Supplier id "${cell('id').slice(0, 64)}" can only use letters, digits and : . _ # - (up to 64).` });
    const amount = parseAmount(cell('amount'));
    if (amount === undefined) return out.rejected.push({ line, reason: `The amount "${cell('amount')}" is not a positive number, or could be read two ways (write 1250 or 1250.00).` });
    const currency = cell('currency').toUpperCase() || undefined;
    out.lines.push({ line, vendorId: cell('id'), iban, amount, currency, name: cell('name') || undefined });
  });
  if (rows.length - 1 > MAX_LINES) out.rejected.push({ line: MAX_LINES + 2, reason: `Only the first ${MAX_LINES} payments are checked.` });
  return out;
}

/** Reads a CSV or a pain.001 file. Pure: nothing is matched or written here. */
export function parsePaymentFile(text: string): PaymentFile {
  const t = text.replace(/^﻿/, '').trim();
  return t.startsWith('<') ? parsePain001(t) : parseCsvFile(t);
}

/**
 * Fills in the supplier of lines that came without one, from the IBAN: the verified account on file,
 * the new account of an open change, or an account already rejected as fraud. Lines with a supplier
 * id keep it (the gate then checks that the IBAN is that supplier's verified account).
 */
export function matchSuppliers(lines: FileLine[], states: VendorState[]): FileLine[] {
  // The most suspicious claim wins: an account rejected as fraud, then the new account of an open
  // change, and only then a verified account. If two suppliers ever claimed the same account, the line
  // would land on the one that blocks or holds it.
  const owner = (iban: string) =>
    states.find((s) => s.rejectedIbans.map(normalizeIban).includes(iban))
    ?? states.find((s) => s.pending && normalizeIban(s.pending.request.newIban) === iban)
    ?? states.find((s) => normalizeIban(s.vendor.verifiedIban) === iban);
  return lines.map((l) => (l.vendorId ? l : { ...l, vendorId: owner(l.iban)?.vendor.id ?? '' }));
}

/**
 * The payment file arrives pasted as text, or from the file picker as a data URL or as base64.
 * Bare base64 is decoded only when it is one unbroken block (a pasted CSV always has line breaks).
 */
export function decodeUpload(raw: string, max = 500_000): string {
  const m = raw.match(/^data:[^,]*;base64,(.*)$/s);
  const b64 = m ? m[1] : raw.length >= 16 && raw.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(raw) ? raw : undefined;
  const text = b64 !== undefined ? Buffer.from(b64, 'base64').toString('utf8') : raw;
  return text.slice(0, max);
}
