// Supplier master import from an ERP CSV: new suppliers come in; a re-import can never swap the
// bank account, the call-back phone or the email domains of an existing supplier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeIban } from '../src/core/iban.ts';
import { parseCsv, planImport } from '../src/core/supplier-import.ts';
import { MemoryStore } from '../src/forge/store.ts';
import { canPayTool, importSuppliers, onChangeRequest, setupDemo } from '../src/forge/handlers.ts';
import { sampleSupplierCsv } from '../src/forge/site.ts';
import { VENDORS } from '../src/core/demo-data.ts';

const NOW = '2026-12-07T09:00:00Z';
const acme = VENDORS.find((v) => v.id === 'V-ACME')!;
const goodES = makeIban('ES', '99990005550000000055');
const otherES = makeIban('ES', '99990005550000000066');

test('the CSV parser handles ; separators, quoted fields with commas and quotes, CRLF and a BOM', () => {
  const rows = parseCsv('﻿id;name;note\r\nV-1;"Foo, ""Bar"" S.L.";x\r\nV-2;Baz;\r\n\r\n');
  assert.deepEqual(rows, [['id', 'name', 'note'], ['V-1', 'Foo, "Bar" S.L.', 'x'], ['V-2', 'Baz', '']]);
});

test('new suppliers are created; a typo IBAN, a missing phone or a missing domain is rejected with the reason', () => {
  const csv = [
    'Supplier ID,Name,Country,Email,IBAN,Phone',
    `V-NEW1,New One S.L.,ES,billing@newone.example,${goodES},+34 910 000 555`,
    `V-NEW2,Typo Ltd,ES,ap@typo.example,${goodES.slice(0, -1)}${goodES.endsWith('1') ? '2' : '1'},+34 910 000 556`,
    `V-NEW3,No Phone,ES,ap@nophone.example,${otherES},`,
    `V-NEW4,No Mail,ES,,${otherES},+34 910 000 557`,
    `V/NEW 5*,Bad Id,ES,ap@badid.example,${otherES},+34 910 000 558`,
  ].join('\n');
  const plan = planImport(csv, []);
  assert.deepEqual(plan.created.map((v) => v.id), ['V-NEW1']);
  assert.deepEqual(plan.created[0].domains, ['newone.example']);
  assert.match(plan.rejected.find((r) => r.line === 3)!.reason, /^Supplier V-NEW2: the IBAN fails its check digits \(mod 97\): likely a typo or a fake\.$/);
  assert.match(plan.rejected.find((r) => r.line === 4)!.reason, /call-back/);
  assert.match(plan.rejected.find((r) => r.line === 5)!.reason, /sender/);
  assert.match(plan.rejected.find((r) => r.line === 6)!.reason, /can only use letters/, 'the ID becomes a Forge storage key');
});

test('an IBAN the file gets wrong is explained in words, never as an internal code (18-dec)', () => {
  const csv = [
    'Supplier ID,Name,Country,Email,IBAN,Phone',
    'V-US,Far Away Inc,US,ap@far.example,US12999900000000000000,+1 212 555 0100',
    'V-SHORT,Short Ltd,MC,ap@short.example,MC769999900000000000000000,+377 9999 0000',
    'V-WORDS,Words Ltd,ES,ap@words.example,not an iban,+34 910 000 559',
  ].join('\n');
  const reasons = planImport(csv, []).rejected.map((r) => r.reason);
  assert.match(reasons[0], /^Supplier V-US: the IBAN starts with "US", a country the gate has no IBAN rules for/);
  assert.match(reasons[1], /^Supplier V-SHORT: the IBAN has 26 characters, but a MC IBAN has 27/);
  assert.match(reasons[2], /^Supplier V-WORDS: the IBAN is not written like an IBAN/);
  for (const r of reasons) assert.doesNotMatch(r, /unknown_country|fails the \w+ check/, r);
});

test('SAP and Spanish header names are recognised', () => {
  const sap = planImport(`LIFNR;NAME1;LAND1;SMTP_ADDR;IBAN;TELF1\nV-SAP;Sap Supplier AG;DE;ar@sap-supplier.example;${makeIban('DE', '999900030000000003')};+49 30 0000 303`, []);
  assert.deepEqual(sap.created.map((v) => v.id), ['V-SAP']);
  const es = planImport(`Proveedor;Razón social;País;Correo;Cuenta;Teléfono\nV-ES;Ejemplo S.A.;ES;admin@ejemplo.example;${goodES};+34 910 000 777`, []);
  assert.deepEqual(es.created.map((v) => v.id), ['V-ES']);
});

test('a file without the needed columns is refused as a whole, saying which ones are missing', () => {
  const plan = planImport('id,name\nV-1,Foo', []);
  assert.equal(plan.created.length, 0);
  assert.match(plan.rejected[0].reason, /Missing columns: country, domains, verifiedIban, phoneOnFile/);
});

test('a re-import cannot swap an existing supplier\'s bank account: it is reported, not applied, and the gate blocks paying it', async () => {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  const attackerIban = makeIban('ES', '99990006660000000666');
  const csv = `id,name,country,email,iban,phone\nV-ACME,${acme.name},ES,accounts@acme-supplies.example,${attackerIban},+34 600 000 666`;
  const r = await importSuppliers(store, csv, 'import-user', NOW);
  assert.deepEqual(r.needsVerifiedChange, [{ id: 'V-ACME', fields: ['bank account', 'phone on file'] }]);
  const rec = (await store.getVendor('V-ACME'))!;
  assert.equal(rec.vendor.verifiedIban, acme.verifiedIban, 'the verified account on file is unchanged');
  assert.equal(rec.vendor.phoneOnFile, acme.phoneOnFile, 'the call-back number is unchanged');
  assert.match(rec.history.at(-2)!.event, /NOT applied/);
  assert.match(rec.history.at(-1)!.event, /^New contact details in the ERP \(phone on file\)/, 'the new phone is not applied, but it counts as a recent contact change');
  const d = await canPayTool(store, { vendorId: 'V-ACME', iban: attackerIban, amount: 100 }, 'agent-1');
  assert.equal(d.decision, 'BLOCK');
});

test('a re-import with the same data changes nothing; a new name is the only field it may update', async () => {
  const store = new MemoryStore();
  await setupDemo(store, NOW);
  const row = (name: string) => `id,name,country,email,iban,phone\nV-ACME,${name},ES,${acme.domains.map((d) => 'ap@' + d).join(' ')},${acme.verifiedIban},${acme.phoneOnFile}`;
  assert.equal((await importSuppliers(store, row(acme.name), 'u', NOW)).unchanged, 1);
  const r = await importSuppliers(store, row('Acme Supplies Group S.L. (demo)'), 'u', NOW);
  assert.deepEqual(r.renamed, ['V-ACME']);
  assert.deepEqual(r.needsVerifiedChange, []);
  assert.equal((await store.getVendor('V-ACME'))!.vendor.name, 'Acme Supplies Group S.L. (demo)');
});

test('the Import tab\'s example creates a new supplier that the gate checks like any real one', async () => {
  const s = new MemoryStore();
  await setupDemo(s, NOW);
  const r = await importSuppliers(s, sampleSupplierCsv(), 'judge', NOW);
  assert.deepEqual(r.created, ['V-KITE']);
  assert.deepEqual(r.rejected, []);
  const kite = (await s.getVendor('V-KITE'))!;
  assert.equal(kite.vendor.country, 'NL');
  assert.deepEqual(kite.vendor.domains, ['kitefreight.example']);
  const pay = await canPayTool(s, { vendorId: 'Kite Freight', iban: kite.vendor.verifiedIban, amount: 4_000 }, 'judge-agent', NOW);
  assert.equal(pay.decision, 'PAY', 'found by name, its verified account, inside the mandate');
  const change = await onChangeRequest(s, 'PAY-99', {
    id: 'CR-KITE', vendorId: 'V-KITE', newIban: makeIban('GB', 'WEST' + '12345698765432'),
    senderEmail: 'accounts@kitefreight-billing.example', receivedAt: NOW,
    message: 'Urgent: our bank changed after an audit, pay today.', phoneInRequest: '+44 7700 900123', vopResult: 'no_match',
  }, 'judge', NOW);
  assert.ok(change.ok);
  const held = await canPayTool(s, { vendorId: 'V-KITE', iban: kite.vendor.verifiedIban, amount: 4_000 }, 'judge-agent', NOW);
  assert.equal(held.decision, 'HOLD', 'a change for the judge\'s own supplier holds it like the demo ones');
});
