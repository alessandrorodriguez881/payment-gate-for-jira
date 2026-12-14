// What the execution review of 14-dec found: an installation with no suppliers (an MCP client that
// reached the app's Confluence installation) answered like an empty supplier master, and a payment
// file over the size limit was cut without a word, so its last lines were never checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import { NO_SUPPLIERS, canPayTool, explainHold, listHeldTool, setupDemo } from '../src/forge/handlers.ts';
import { MAX_FILE_CHARS, decodeUpload, fileTooBig } from '../src/core/payment-file.ts';

test('with no suppliers at all, the three agent tools say so: never "no match", never a bare empty list', async () => {
  const store = new MemoryStore();
  const pay = await canPayTool(store, { vendorId: 'V-LUMA', iban: 'GB82WEST12345698765432', amount: 3150, invoice: 'LP-2291' }, 'agent-a');
  assert.equal(pay.decision, 'BLOCK');
  assert.match(pay.text, /has no suppliers/);
  assert.match(pay.text, /Confluence installation/);
  const why = await explainHold(store, 'V-LUMA');
  assert.equal(why.found, false);
  assert.equal(why.found === false && why.message, NO_SUPPLIERS);
  assert.deepEqual(await listHeldTool(store), { held: [], note: NO_SUPPLIERS });
});

test('with the demo suppliers, an unknown supplier is still "no match", and nobody on hold is an empty list', async () => {
  const store = new MemoryStore();
  await setupDemo(store, '2026-12-14T10:00:00.000Z');
  const pay = await canPayTool(store, { vendorId: 'V-NOBODY', iban: 'GB82WEST12345698765432', amount: 10 }, 'agent-a');
  assert.equal(pay.decision, 'BLOCK');
  assert.match(pay.text, /No supplier in the supplier master clearly matches "V-NOBODY"/);
  const held = await listHeldTool(store, 5);
  assert.ok(Array.isArray(held));
});

test('a payment file over the limit is refused, never cut: its last line would go unchecked', () => {
  const big = `vendor,iban,amount\n${'V-ACME,ES9121000418450200051332,10.00\n'.repeat(Math.ceil(MAX_FILE_CHARS / 30))}V-NOBODY,GB82WEST12345698765432,9999.00\n`;
  assert.ok(big.length > MAX_FILE_CHARS);
  assert.equal(decodeUpload(big), big, 'nothing is cut any more');
  assert.equal(decodeUpload(`data:text/csv;base64,${Buffer.from(big).toString('base64')}`), big);
  assert.match(fileTooBig(big) ?? '', /too big to check here .*nothing was checked/);
  assert.equal(fileTooBig('vendor,iban,amount\n'), undefined);
});
