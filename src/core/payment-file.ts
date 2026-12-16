// The payment file an ERP sends to the bank, checked by the gate before it goes: "before you upload
// the file to the bank, pass it through the gate". Two formats:
//  - CSV (supplier id optional, IBAN, amount, currency), with English, Spanish, German and SAP headers;
//  - SEPA credit transfer "pain.001" XML (the standard bank file), read without an XML library: only
//    the creditor name, the creditor IBAN and the instructed amount of each transaction are used.
// A line without a supplier id is matched to the supplier master by its IBAN (the verified account,
// the new account of an open change, or a rejected account). An IBAN no supplier has stays unmatched,
// and the gate blocks it. Amounts that could be read two ways ("1.250", "1,250") are rejected.
import { normalizeIban, oddAccountCharacter } from './iban';
import { columnOf, csvSeparator, headerKey, parseCsv } from './supplier-import';
import type { RunLine, VendorState } from './gate';

/**
 * One payment of a file. `typed` is the account exactly as the file writes it, kept only when it has a
 * character people do not type in an account (an invisible one, or a look-alike): the gate blocks it.
 */
export interface FileLine extends RunLine { line: number; name?: string; typed?: string }
/** `whole`: a problem with the file itself (its totals), so no line of it may be approved or cleaned. */
export interface PaymentFile { format: 'csv' | 'pain.001'; lines: FileLine[]; rejected: { line: number; reason: string; whole?: boolean }[] }

const typedIfOdd = (raw: string) => (oddAccountCharacter(raw) ? { typed: raw } : {});

const MAX_LINES = 500;

// Column names as headerKey gives them, the more specific first (columnOf picks by this order): a file
// with "Account" (the payer's own) and "Beneficiary IBAN" reads the beneficiary's (6-dec). Bank portals
// and ERPs call the columns "Payee", "Beneficiary", "Amount (EUR)", "Betrag in EUR" or "Amount in LC".
const ALIASES = {
  id: ['supplierid', 'vendorid', 'suppliercode', 'vendorcode', 'suppliernumber', 'vendornumber', 'lifnr', 'codproveedor', 'kreditor', 'lieferant', 'vendor', 'supplier', 'proveedor', 'id'],
  iban: ['iban', 'creditoriban', 'beneficiaryiban', 'payeeiban', 'recipientiban', 'supplieriban', 'vendoriban', 'ibancode', 'ibannumber',
    'ibanbeneficiario', 'ibandestino', 'cuentadestino', 'cuentabeneficiario', 'empfangeriban', 'ibanempfanger', 'creditoraccount', 'bankaccount', 'account', 'cuenta', 'konto'],
  amount: ['amount', 'paymentamount', 'invoiceamount', 'amountpaid', 'instdamt', 'importe', 'importepago', 'monto', 'betrag', 'zahlbetrag', 'rechnungsbetrag', 'wrbtr', 'amt', 'total'],
  currency: ['currency', 'currencycode', 'ccy', 'crcy', 'curr', 'moneda', 'divisa', 'waers', 'wahrung', 'wahrungsschlussel'],
  name: ['suppliername', 'vendorname', 'creditorname', 'payeename', 'beneficiaryname', 'recipientname', 'name1', 'name', 'creditor', 'payee', 'beneficiary', 'recipient',
    'nombrebeneficiario', 'beneficiario', 'razonsocial', 'titular', 'nombre', 'empfanger'],
} as const;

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

// A bank's XML parser ignores comments and processing instructions, and reads CDATA as text. Do the
// same before looking for tags, so a decoy account hidden in one of them is never the one checked
// (fresh-eyes review, 21-nov).
const stripXml = (x: string) => x
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/<\?[\s\S]*?\?>/g, '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
/** One credit transfer transaction (CdtTrfTxInf) of a pain.001 file, with or without a namespace prefix. */
const TX = /<(?:\w+:)?CdtTrfTxInf[\s>][\s\S]*?<\/(?:\w+:)?CdtTrfTxInf>/g;

/** pain.001 XML: one line per CdtTrfTxInf (credit transfer transaction). */
function parsePain001(xml: string): PaymentFile {
  const out: PaymentFile = { format: 'pain.001', lines: [], rejected: [] };
  const count = (block: string, t: string) => (block.match(new RegExp(`<(?:\\w+:)?${t}[\\s>]`, 'g')) ?? []).length;
  const tag = (block: string, path: string[]): { text: string; raw: string; attrs: string } | undefined => {
    let cur = block;
    let attrs = '';
    for (const t of path) {
      const m = cur.match(new RegExp(`<(?:\\w+:)?${t}(\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${t}>`));
      if (!m) return undefined;
      attrs = m[1] ?? '';
      cur = m[2];
    }
    // `raw` is the value as written: trim() would also drop a byte-order mark, which a bank would read.
    return { text: cur.trim(), raw: cur, attrs };
  };
  const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const stripped = stripXml(xml);
  const blocks = stripped.match(TX) ?? [];
  if (blocks.length === 0) out.rejected.push({ line: 1, reason: 'No credit transfer (CdtTrfTxInf) found in this pain.001 file.' });
  blocks.slice(0, MAX_LINES).forEach((b, i) => {
    const line = i + 1;
    // One transaction pays one account one amount: anything else is refused, never guessed.
    if (count(b, 'CdtrAcct') > 1 || count(b, 'IBAN') > 1) return out.rejected.push({ line, reason: `Transaction ${line}: more than one creditor account.` });
    if (count(b, 'Amt') > 1 || count(b, 'InstdAmt') > 1) return out.rejected.push({ line, reason: `Transaction ${line}: more than one amount.` });
    const account = tag(b, ['CdtrAcct', 'Id', 'IBAN']);
    const iban = account?.text;
    const amt = tag(b, ['Amt', 'InstdAmt']);
    const name = tag(b, ['Cdtr', 'Nm'])?.text;
    if (!iban) return out.rejected.push({ line, reason: `Transaction ${line}: no creditor IBAN.` });
    // pain.001 amounts always use a dot and up to 5 decimals in the schema; the gate accepts up to 2.
    const amount = amt && /^\d+(\.\d{1,2})?$/.test(amt.text) ? Number(amt.text) : undefined;
    if (!amount) return out.rejected.push({ line, reason: `Transaction ${line}: the amount "${amt?.text ?? ''}" is not a positive number with up to 2 decimals.` });
    const ccy = amt!.attrs.match(/Ccy="([A-Z]{3})"/)?.[1];
    out.lines.push({ line, vendorId: '', iban: normalizeIban(iban), amount, currency: ccy, name: name ? unescape(name) : undefined, ...typedIfOdd(account!.raw) });
  });
  if (blocks.length > MAX_LINES) out.rejected.push({ line: MAX_LINES + 1, reason: `Only the first ${MAX_LINES} transactions are checked.` });
  if (blocks.length) checkTotals(stripped, out);
  return out;
}

// The file's own counts and control sums must add up (6-dec). A bank refuses a file whose NbOfTxs or
// CtrlSum is wrong, and a payment added or removed by hand often leaves them wrong: two people must never
// sign a file whose header says something else than its payments. So the whole file is refused, and not
// cleaned either (cleaning rewrites the totals, which would hide it). Both totals are optional.
const PMTINF = /<(?:\w+:)?PmtInf[\s>][\s\S]*?<\/(?:\w+:)?PmtInf>/g;
const amountCents = (tx: string) => {
  const s = tx.match(/<(?:\w+:)?InstdAmt[^>]*>([^<]*)</)?.[1].trim() ?? '';
  return /^\d+(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : Number.NaN;
};
/** A CtrlSum in cents, exactly: "16050.000" is 16050.00, "16050.004" is not a sum of cents at all. */
const sumCents = (s: string) => {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  const frac = (m?.[2] ?? '').padEnd(2, '0');
  return m && !/[1-9]/.test(frac.slice(2)) ? Number(m[1]) * 100 + Number(frac.slice(0, 2)) : Number.NaN;
};

function totalsProblems(who: string, has: string, head: string, txs: string[]): string[] {
  const out: string[] = [];
  const nb = head.match(/<(?:\w+:)?NbOfTxs>([^<]*)</)?.[1].trim();
  const sum = head.match(/<(?:\w+:)?CtrlSum>([^<]*)</)?.[1].trim();
  if (nb !== undefined && !(/^\d+$/.test(nb) && Number(nb) === txs.length)) {
    out.push(`${who} says NbOfTxs ${nb || '(empty)'}, but ${has} ${txs.length} payment${txs.length === 1 ? '' : 's'}.`);
  }
  const total = txs.reduce((s, tx) => s + amountCents(tx), 0);
  // An amount the check cannot read is already refused on its own line: no second message for it.
  if (sum !== undefined && !Number.isNaN(total) && sumCents(sum) !== total) {
    out.push(`${who} says CtrlSum ${sum || '(empty)'}, but its payments add up to ${(total / 100).toFixed(2)}.`);
  }
  return out;
}

function checkTotals(x: string, out: PaymentFile) {
  const refuse = (line: number, reasons: string[]) => reasons.forEach((r) => out.rejected.push({ line, reason: `${r} A bank refuses such a file: export it again from the ERP.`, whole: true }));
  const header = x.match(/<(?:\w+:)?GrpHdr[\s>][\s\S]*?<\/(?:\w+:)?GrpHdr>/)?.[0];
  if (header) refuse(1, totalsProblems("The file's header", 'the file has', header, x.match(TX) ?? []));
  // A block's problem is shown on the line of its first transaction.
  let before = 0;
  (x.match(PMTINF) ?? []).forEach((block, k) => {
    const txs = block.match(TX) ?? [];
    const cut = block.search(/<(?:\w+:)?CdtTrfTxInf[\s>]/);
    const id = block.match(/<(?:\w+:)?PmtInfId>([^<]*)</)?.[1].trim();
    refuse(before + 1, totalsProblems(`Payment block ${id || `number ${k + 1}`}`, 'it has', cut < 0 ? block : block.slice(0, cut), txs));
    before += txs.length;
  });
}

function parseCsvFile(text: string): PaymentFile {
  const out: PaymentFile = { format: 'csv', lines: [], rejected: [] };
  const rows = parseCsv(text);
  if (rows.length < 2) {
    out.rejected.push({ line: 1, reason: 'The file needs a header row and at least one payment.' });
    return out;
  }
  const header = rows[0].map(headerKey);
  const col = Object.fromEntries(Object.entries(ALIASES).map(([f, names]) => [f, columnOf(header, names)])) as Record<keyof typeof ALIASES, number>;
  const missing = (['iban', 'amount'] as const).filter((f) => col[f] < 0);
  if (missing.length) {
    out.rejected.push({ line: 1, reason: `Missing ${missing.length === 1 ? 'column' : 'columns'}: ${missing.join(', ')}. Expected headers like: supplier id, iban, amount, currency.` });
    return out;
  }
  rows.slice(1, MAX_LINES + 1).forEach((r, i) => {
    const line = i + 2;
    const cell = (f: keyof typeof ALIASES) => (col[f] >= 0 ? (r[col[f]] ?? '').trim() : '');
    const iban = normalizeIban(cell('iban'));
    if (!iban) return out.rejected.push({ line, reason: 'No IBAN.' });
    // The account as written: trim() would also drop a byte-order mark, which a bank would read.
    const typed = typedIfOdd(r[col.iban] ?? '');
    // The supplier id is looked up in Forge storage, whose keys allow only these characters.
    if (cell('id') && !/^[A-Za-z0-9:._#-]{1,64}$/.test(cell('id'))) return out.rejected.push({ line, reason: `Supplier id "${cell('id').slice(0, 64)}" can only use letters, digits and : . _ # - (up to 64).` });
    const amount = parseAmount(cell('amount'));
    if (amount === undefined) return out.rejected.push({ line, reason: `The amount "${cell('amount')}" is not a positive number, or could be read two ways (write 1250 or 1250.00).` });
    const currency = cell('currency').toUpperCase() || undefined;
    out.lines.push({ line, vendorId: cell('id'), iban, amount, currency, name: cell('name') || undefined, ...typed });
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
 * The file for the bank with only the lines the gate cleared (final review, 2-dec): the person sends
 * this one, and the other lines wait until someone clears them. `keep` holds the line numbers that
 * parsePaymentFile gave the PAY lines. A CSV keeps its header, separator and line breaks. A pain.001
 * keeps everything except the other transactions (and comments, which the check ignores too); its
 * counts and control sums (NbOfTxs, CtrlSum, where the file has them) are recomputed, and a payment
 * block left with no transaction is removed. Undefined when no line is kept.
 */
export function cleanPaymentFile(text: string, keep: Iterable<number>): string | undefined {
  const t = text.replace(/^\uFEFF/, '').trim();
  const lines = new Set(keep);
  const eol = t.includes('\r\n') ? '\r\n' : '\n';
  return t.startsWith('<') ? cleanPain001(t, lines, eol) : cleanCsv(t, lines, eol);
}

function cleanCsv(t: string, keep: Set<number>, eol: string): string | undefined {
  const rows = parseCsv(t);
  // Line numbers as parseCsvFile gives them: the header is line 1, the first payment line 2.
  const kept = rows.slice(1, MAX_LINES + 1).filter((_r, i) => keep.has(i + 2));
  if (!kept.length) return undefined;
  const sep = csvSeparator(t);
  const cell = (f: string) => (f.includes(sep) || /["\r\n]/.test(f) ? `"${f.replace(/"/g, '""')}"` : f);
  return [rows[0], ...kept].map((r) => r.map(cell).join(sep)).join(eol) + eol;
}

function cleanPain001(t: string, keep: Set<number>, eol: string): string | undefined {
  const decl = t.match(/^<\?xml[\s\S]*?\?>/)?.[0];
  const cents = (tx: string) => Math.round(Number(tx.match(/<(?:\w+:)?InstdAmt[^>]*>([^<]*)</)?.[1].trim() ?? 0) * 100);
  // A block's own NbOfTxs and CtrlSum (only if it has them), set to what its transactions add up to.
  const totals = (block: string, txs: string[]) => {
    const cut = block.search(/<(?:\w+:)?CdtTrfTxInf[\s>]/);
    const sum = txs.reduce((s, tx) => s + cents(tx), 0);
    return (cut < 0 ? block : block.slice(0, cut))
      .replace(/(<(?:\w+:)?NbOfTxs>)[^<]*(<\/(?:\w+:)?NbOfTxs>)/, (_m, a: string, b: string) => `${a}${txs.length}${b}`)
      .replace(/(<(?:\w+:)?CtrlSum>)[^<]*(<\/(?:\w+:)?CtrlSum>)/, (_m, a: string, b: string) => `${a}${(sum / 100).toFixed(2)}${b}`)
      + (cut < 0 ? '' : block.slice(cut));
  };
  // Numbered exactly as the check numbered them: the same stripped text, the same pattern, in order.
  let n = 0;
  const body = stripXml(t).replace(new RegExp(`[ \\t]*${TX.source}[ \\t]*(?:\\r?\\n)?`, 'g'), (tx) => (keep.has(++n) ? tx : ''));
  const kept = body.match(TX) ?? [];
  if (!kept.length) return undefined;
  const out = body
    .replace(/[ \t]*<(?:\w+:)?PmtInf[\s>][\s\S]*?<\/(?:\w+:)?PmtInf>[ \t]*(?:\r?\n)?/g, (p) => {
      const txs = p.match(TX) ?? [];
      return txs.length ? totals(p, txs) : '';
    })
    .replace(/<(?:\w+:)?GrpHdr[\s>][\s\S]*?<\/(?:\w+:)?GrpHdr>/, (h) => totals(h, kept));
  return (decl ? decl + eol : '') + out.trim() + eol;
}

/**
 * Fills in the supplier of lines that came without one, from the IBAN: the verified account on file,
 * the new account of an open change, or an account already rejected as fraud. Lines with a supplier
 * id keep it (the gate then checks that the IBAN is that supplier's verified account).
 */
export function matchSuppliers(lines: FileLine[], states: VendorState[]): FileLine[] {
  // The most suspicious claim wins: an account rejected as fraud, then the new account of an open
  // change, then the verified account of a supplier on hold, and only then a verified account. Two
  // suppliers can share a verified account (factoring, §2.7): the line lands on the one that blocks or
  // holds it, never on the one that would pay (second review, 10-dec).
  const owner = (iban: string) =>
    states.find((s) => s.rejectedIbans.map(normalizeIban).includes(iban))
    ?? states.find((s) => s.pending && normalizeIban(s.pending.request.newIban) === iban)
    ?? states.find((s) => s.pending && normalizeIban(s.vendor.verifiedIban) === iban)
    ?? states.find((s) => normalizeIban(s.vendor.verifiedIban) === iban);
  return lines.map((l) => (l.vendorId ? l : { ...l, vendorId: owner(l.iban)?.vendor.id ?? '' }));
}

/**
 * The payment file arrives pasted as text, or from the file picker as a data URL or as base64.
 * Bare base64 is decoded only when it is one unbroken block (a pasted CSV always has line breaks).
 */
/** UTF-8 when the bytes are UTF-8; otherwise Windows-1252, as Excel saves a CSV on Windows (12-dec: "Caf\uFFFD M\uFFFDller"). */
function textOf(bytes: Buffer): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* not UTF-8 */ }
  try { return new TextDecoder('windows-1252').decode(bytes); } catch { return bytes.toString('latin1'); }
}

/** Larger files are refused, never cut: a cut file hid its last lines from the check (review, 14-dec). */
export const MAX_FILE_CHARS = 500_000;
export const fileTooBig = (text: string): string | undefined => text.length > MAX_FILE_CHARS
  ? 'This file is too big to check here (over 500,000 characters), so nothing was checked. Split it into smaller files.'
  : undefined;

export function decodeUpload(raw: string): string {
  const m = raw.match(/^data:[^,]*;base64,(.*)$/s);
  const b64 = m ? m[1] : raw.length >= 16 && raw.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(raw) ? raw : undefined;
  const text = b64 !== undefined ? textOf(Buffer.from(b64, 'base64')) : raw;
  return text;
}
