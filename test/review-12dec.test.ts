// What the execution review of 12-dec found outside the Jira flows: IBANs from the rest of SEPA, the
// reason a person reads, a label before the account, a CSV saved by Excel on Windows, and a file that
// a reset removed. (The flows themselves are in try-it.test.ts.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkIban, ibanProblem, normalizeIban } from '../src/core/iban.ts';
import { decodeUpload } from '../src/core/payment-file.ts';
import { MemoryStore } from '../src/forge/store.ts';
import { approveRelease } from '../src/forge/releases.ts';

test('a valid IBAN from any SEPA country passes: Monaco, Liechtenstein, Iceland, San Marino, Andorra, Vatican City, Gibraltar', () => {
  // Invented accounts with correct check digits (no real bank codes).
  for (const iban of ['MC7699999000000000000000000', 'LI8299999000000000000', 'IS289999000000000000000000', 'SM05X9999999999000000000000',
    'AD2799999999000000000000', 'VA56999000000000000000', 'GI83DEMO000000000000000']) {
    assert.equal(checkIban(iban).ok, true, iban);
  }
});

test('what is wrong with an IBAN is said for a person, never as an internal code', () => {
  assert.match(ibanProblem(checkIban('US12999900000000000000')), /starts with "US", a country the gate has no IBAN rules for/);
  assert.match(ibanProblem(checkIban('MC769999900000000000000000')), /has 26 characters, but a MC IBAN has 27/);
  assert.match(ibanProblem(checkIban('MC7799999000000000000000000')), /check digits/);
  for (const bad of ['', 'not an iban', 'US12999900000000000000', 'MC769999900000000000000000', 'MC7799999000000000000000000']) {
    assert.doesNotMatch(ibanProblem(checkIban(bad)), /unknown_country|fails the \w+ check/, bad);
  }
});

test('"IBAN:" before the account is a label, not part of it', () => {
  assert.equal(normalizeIban('IBAN: GB62 DEMO 0000 0012 3456 78'), 'GB62DEMO00000012345678');
  assert.equal(normalizeIban('iban GB62DEMO00000012345678'), 'GB62DEMO00000012345678');
  assert.equal(checkIban('IBAN GB62 DEMO 0000 0012 3456 78').ok, true);
});

test('a CSV saved by Excel on Windows (Windows-1252) keeps its accents, and UTF-8 still reads as UTF-8', () => {
  const csv = 'Supplier;IBAN;Amount\nCafé Müller S.L.;IE59DEMO99990300000003;10.00\n';
  assert.equal(decodeUpload(Buffer.from(csv, 'latin1').toString('base64')), csv);
  assert.equal(decodeUpload(`data:text/csv;base64,${Buffer.from(csv, 'utf8').toString('base64')}`), csv);
});

test('approving a file that a reset removed says what to do next', async () => {
  const r = await approveRelease(new MemoryStore(), 'R-20261212-gone', 'someone', '2026-12-12T10:00:00Z');
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.message, /Check the payment file again in step 1/);
});
