// The signed file for the bank (4-dec): two different people approve the file for the bank, the gate
// checks every line again at the second approval, and the app signs it with its Ed25519 key.
// "Verify before upload" says whether a file is exactly the signed one and, if not, which line changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import type { JiraPort, ProjectRef } from '../src/forge/jira.ts';
import { onIssueCreatedFor, sampleSupplierCsv, samplePaymentFile, setupSite, tryItSite } from '../src/forge/site.ts';
import { importSuppliers, onChangeRequest } from '../src/forge/handlers.ts';
import { approveFile, approveRelease, releasesPage, releaseView, verifyFile } from '../src/forge/releases.ts';
import { fileHash, fingerprintOf, newSigningKey, signText, verifyText } from '../src/core/release.ts';
import { makeIban } from '../src/core/iban.ts';
import { CHANGE_REQUESTS } from '../src/core/demo-data.ts';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyBankFile } from '../scripts/verify-bank-file.mjs';

const NOW = '2026-12-07T09:00:00Z';
const LATER = '2026-12-07T09:20:00Z';

class FakeJira implements JiraPort {
  issues = new Map<string, { props: Record<string, unknown> }>();
  async findProject(): Promise<ProjectRef> { return { id: '10000', key: 'PAY', name: 'Supplier payments', issueTypeId: '10001' }; }
  async createIssue(input: { project: ProjectRef; properties: { key: string; value: unknown }[] }) {
    const key = `PAY-${this.issues.size + 1}`;
    this.issues.set(key, { props: Object.fromEntries(input.properties.map((p) => [p.key, structuredClone(p.value)])) });
    return key;
  }
  async issueExists(k: string) { return this.issues.has(k); }
  async getProperty<T>(k: string, prop: string) { return this.issues.get(k)?.props[prop] as T | undefined; }
  async setProperty(k: string, prop: string, value: unknown) { this.issues.get(k)!.props[prop] = structuredClone(value); }
  async isAdmin(_accountId: string) { return true; }
}

// The judge's demo: Acme, Orbis and Nordlicht have a change open; Bluewave and Luma can be paid.
async function demo() {
  const store = new MemoryStore();
  const jira = new FakeJira();
  const r = await setupSite(store, jira, NOW);
  assert.ok(r.ok);
  for (const k of r.created) await onIssueCreatedFor(store, jira, k, 'app-user', NOW);
  return { store, jira };
}

// The sample SEPA file, approved by alice and signed with the CFO demo persona.
async function signedSample(store: MemoryStore) {
  const first = await approveFile(store, samplePaymentFile('pain.001'), 'alice', NOW);
  assert.ok(first.ok);
  const second = await approveRelease(store, first.release.id, 'alice', LATER, 'demo-cfo');
  assert.ok(second.ok, 'message' in second ? second.message : '');
  return second.release;
}

const blueHold = () => ({ ...CHANGE_REQUESTS.find((c) => c.req.id === 'CR-4')!.req, id: 'CR-NEW' });

test('Ed25519: the signature checks with the public key; one changed character or another key fails', () => {
  const k = newSigningKey();
  const sig = signText('Release R-1: 2 payments', k.privatePem);
  assert.equal(verifyText('Release R-1: 2 payments', sig, k.publicPem), true);
  assert.equal(verifyText('Release R-1: 3 payments', sig, k.publicPem), false);
  assert.equal(verifyText('Release R-1: 2 payments', sig, newSigningKey().publicPem), false);
  assert.equal(verifyText('Release R-1: 2 payments', 'not a signature', k.publicPem), false);
  assert.match(k.fingerprint, /^[0-9A-F]{4}( [0-9A-F]{4}){3}$/);
  assert.equal(fingerprintOf(k.publicPem), k.fingerprint);
});

test('line endings, a byte-order mark and blank space at either end do not change the file fingerprint; a change inside does', () => {
  assert.equal(fileHash('a;b\r\nc;d'), fileHash('﻿a;b\nc;d\n'));
  assert.notEqual(fileHash('a;b\nc;d'), fileHash('a;b\nc;e'));
});

test('four eyes: the person who approved cannot sign too; a second person (here a demo persona) signs, and the file verifies', async () => {
  const { store } = await demo();
  const first = await approveFile(store, samplePaymentFile('pain.001'), 'alice', NOW);
  assert.ok(first.ok);
  const r = first.release;
  assert.equal(r.state, 'WAITING');
  assert.equal(r.demo, true);
  assert.deepEqual(r.payments.map((p) => p.supplier), ['Bluewave Cloud Ltd (demo)', 'Luma Print S.r.l. (demo)']);

  const same = await approveRelease(store, r.id, 'alice', LATER);
  assert.equal(same.ok, false);
  assert.ok('fourEyes' in same && same.fourEyes);
  assert.equal((await store.getRelease(r.id))!.state, 'WAITING');

  const signed = await approveRelease(store, r.id, 'alice', LATER, 'demo-cfo');
  assert.ok(signed.ok);
  const rec = (await store.getRelease(r.id))!;
  assert.equal(rec.state, 'SIGNED');
  assert.deepEqual(rec.approvals.map((a) => a.by), ['alice', 'demo-cfo']);
  assert.ok(rec.statement!.includes(`SHA-256 ${rec.sha256}`));
  assert.ok(rec.statement!.includes('Bluewave Cloud Ltd (demo)'));
  assert.equal(verifyText(rec.statement!, rec.signature!, rec.publicPem!), true);
  assert.match(signed.release.signatureFile!, /BEGIN PUBLIC KEY/);
  assert.doesNotMatch(signed.release.signatureFile!, /PRIVATE/);

  assert.equal((await verifyFile(store, signed.release.file!, 'carol')).verdict, 'SIGNED');
  // The same file saved by a Windows editor (CRLF, BOM) is still the signed file.
  assert.equal((await verifyFile(store, `﻿${signed.release.file!.replace(/\n/g, '\r\n')}\r\n`, 'carol')).verdict, 'SIGNED');
});

test('verify: the signature chosen or pasted instead of the file is named as such, not read as a payment file (18-dec)', async () => {
  const { store } = await demo();
  const first = await approveFile(store, samplePaymentFile('csv'), 'alice', NOW);
  assert.ok(first.ok);
  const signed = await approveRelease(store, first.release.id, 'alice', LATER, 'demo-cfo');
  assert.ok(signed.ok);
  const rec = (await store.getRelease(first.release.id))!;
  // The page's answer was "Missing columns: iban, amount" (a curious-judge run in the browser demo).
  for (const wrong of [signed.release.signatureFile!, rec.statement!, `\r\n${signed.release.signatureFile!.replace(/\n/g, '\r\n')}`, `﻿${signed.release.signatureFile!}`]) {
    const v = await verifyFile(store, wrong, 'carol');
    assert.equal(v.verdict, 'NOT_THE_FILE');
    assert.ok('message' in v && /not the file for the bank/.test(v.message), JSON.stringify(v));
  }
  assert.equal((await verifyFile(store, signed.release.file!, 'carol')).verdict, 'SIGNED');
});

// 18-dec review: the signature's words inside a comment of a changed pain.001 (banks skip comments) made
// the answer "not the file" (yellow) instead of "changed" (red), and the changed line was no longer named.
test('verify: the signature\'s words hidden in a comment do not turn a changed file into "not the file"', async () => {
  const { store } = await demo();
  const r = await signedSample(store);
  assert.ok(r.tampered && r.file);
  const hide = (xml: string) => xml.replace(/(<\?xml[^>]*\?>)/, '$1\n<!--\nPayment Gate for Jira: file for the bank, signed\n-->');
  assert.notEqual(hide(r.tampered!), r.tampered, 'the comment went in');
  assert.equal((await verifyFile(store, hide(r.tampered!), 'carol')).verdict, 'CHANGED');
  assert.notEqual((await verifyFile(store, hide(r.file!), 'carol')).verdict, 'NOT_THE_FILE');
});

test('verify: the fraudster account slipped into line 1 is named, with what the gate says about it', async () => {
  const { store } = await demo();
  const r = await signedSample(store);
  assert.ok(r.tampered);
  const v = await verifyFile(store, r.tampered!, 'carol');
  assert.equal(v.verdict, 'CHANGED');
  assert.ok('changes' in v);
  assert.equal(v.release!.id, r.id);
  assert.equal(v.changes!.length, 1);
  assert.match(v.changes![0], /^Line 1 \(Bluewave Cloud Ltd \(demo\)\): the account is not the approved one: LT•• •••• 0666 instead of IE/);
  assert.ok(v.lines!.some((l) => /HOLD/.test(l)));
  // The gate goes by the account (Acme's unverified new one) and says the file's name too (11-dec).
  assert.ok(v.lines!.some((l) => l.startsWith('Line 1 (Acme Supplies S.L. (demo), named "Bluewave Cloud Ltd" in the file): HOLD.')), v.lines!.join(' | '));
});

test('verify: a changed amount, a missing payment and a change outside the payments are each named', async () => {
  const { store } = await demo();
  const r = await signedSample(store);
  const amount = await verifyFile(store, r.file!.replace('12900.00', '19200.00'), 'carol');
  assert.equal(amount.verdict, 'CHANGED');
  assert.ok('changes' in amount && amount.changes!.some((c) => c.includes('the amount is 19,200.00 instead of 12,900.00')));

  const tx = r.file!.match(/[ \t]*<CdtTrfTxInf>[\s\S]*?<\/CdtTrfTxInf>\n/g)!;
  const missing = await verifyFile(store, r.file!.replace(tx[1], ''), 'carol');
  assert.equal(missing.verdict, 'CHANGED');
  assert.ok('changes' in missing && missing.changes!.some((c) => /Line 2 of the signed file \(Luma Print/.test(c)));

  const other = await verifyFile(store, r.file!.replace('DEMO-RUN', 'DEMO-RUX'), 'carol');
  assert.equal(other.verdict, 'CHANGED');
  assert.ok('changes' in other && /other text in the file changed/.test(other.changes![0]));

  const unknown = await verifyFile(store, 'name;iban;amount;currency\nSomeone;DE89370400440532013000;10.00;EUR', 'carol');
  assert.equal(unknown.verdict, 'UNKNOWN');
});

test('a supplier that goes on hold between the two approvals stops the file: not signed', async () => {
  const { store } = await demo();
  const first = await approveFile(store, samplePaymentFile('pain.001'), 'alice', NOW);
  assert.ok(first.ok);
  // A new bank-detail change for Bluewave comes in before the second person approves.
  await onChangeRequest(store, 'PAY-99', blueHold(), 'demo-ap-clerk', NOW);
  const second = await approveRelease(store, first.release.id, 'bob', LATER);
  assert.equal(second.ok, false);
  assert.ok('stopped' in second && second.stopped);
  const rec = (await store.getRelease(first.release.id))!;
  assert.equal(rec.state, 'STOPPED');
  assert.equal(rec.signature, undefined);
  assert.match(rec.stopped![0], /Line 1 \(Bluewave Cloud Ltd \(demo\)\): HOLD/);
  assert.equal((await verifyFile(store, first.release.file!, 'carol')).verdict, 'STOPPED');
});

test('signed, then the supplier goes on hold: verify says not to upload it now', async () => {
  const { store } = await demo();
  const r = await signedSample(store);
  await onChangeRequest(store, 'PAY-99', blueHold(), 'demo-ap-clerk', LATER);
  const v = await verifyFile(store, r.file!, 'carol');
  assert.equal(v.verdict, 'NOW_HELD');
  assert.ok('lines' in v && v.lines!.some((l) => /Bluewave.*HOLD/.test(l)));
});

test('the same file twice is one release: once signed, sending it again would pay twice', async () => {
  const { store } = await demo();
  const r = await signedSample(store);
  const again = await approveFile(store, samplePaymentFile('pain.001'), 'dave', LATER);
  assert.ok(again.ok);
  assert.equal(again.already, true);
  assert.equal(again.release.id, r.id);
  assert.equal(again.release.state, 'SIGNED');
  assert.equal((await store.listReleases()).length, 1);
});

test('a real supplier imported with a demo id keeps its name: its file is not a demo file, and demo personas cannot approve it (AI review, 19-dec)', async () => {
  const store = new MemoryStore();
  const csv = sampleSupplierCsv().replace(/V-KITE/g, 'V-LUMA').replace(/Kite Freight B\.V\./g, 'Luma Real S.p.A.');
  const imported = await importSuppliers(store, csv, 'admin', NOW);
  assert.deepEqual(imported.created, ['V-LUMA']);
  const kite = makeIban('NL', 'DEMO' + '0000000606');
  const first = await approveFile(store, `name;iban;amount;currency\nLuma Real S.p.A.;${kite};1200.00;EUR`, 'alice', NOW);
  assert.ok(first.ok);
  assert.equal(first.release.demo, false);
  const persona = await approveRelease(store, first.release.id, 'alice', LATER, 'demo-cfo');
  assert.equal(persona.ok, false);
  assert.match(persona.message!, /Demo personas only approve files that pay the five demo suppliers/);
});

test('"Set up demo" and "Try it" stop, and change nothing, where a real supplier uses a demo id (AI review, 19-dec)', async () => {
  const store = new MemoryStore();
  const csv = sampleSupplierCsv().replace(/V-KITE/g, 'V-LUMA').replace(/Kite Freight B\.V\./g, 'Luma Real S.p.A.');
  await importSuppliers(store, csv, 'admin', NOW);
  const jira = new FakeJira();
  for (const run of [setupSite, tryItSite]) {
    const r = await run(store, jira, NOW);
    assert.equal(r.ok, false);
    assert.match((r as { message: string }).message, /your supplier V-LUMA \(Luma Real S\.p\.A\..*\) uses an id of the demo's invented suppliers/);
  }
  assert.match((await store.getVendor('V-LUMA'))!.vendor.name, /^Luma Real S\.p\.A\./);
  assert.equal(await store.getVendor('V-ACME'), undefined);
  assert.equal(jira.issues.size, 0);
});

test('a real supplier: demo personas cannot approve; a second real person signs; others do not see the file', async () => {
  const store = new MemoryStore();
  const imported = await importSuppliers(store, sampleSupplierCsv(), 'admin', NOW);
  assert.deepEqual(imported.created, ['V-KITE']);
  const kite = makeIban('NL', 'DEMO' + '0000000606');
  const first = await approveFile(store, `name;iban;amount;currency\nKite Freight B.V.;${kite};1200.00;EUR`, 'alice', NOW);
  assert.ok(first.ok);
  assert.equal(first.release.demo, false);
  const persona = await approveRelease(store, first.release.id, 'alice', LATER, 'demo-cfo');
  assert.equal(persona.ok, false);
  assert.match(persona.message!, /Demo personas only approve files that pay the five demo suppliers/);
  const bob = await approveRelease(store, first.release.id, 'bob', LATER);
  assert.ok(bob.ok);
  const rec = (await store.getRelease(first.release.id))!;
  assert.equal(releaseView(rec, 'carol').file, undefined);
  assert.equal(releaseView(rec, 'carol').signatureFile, undefined);
  assert.equal(releaseView(rec, 'carol').tampered, undefined);
  assert.ok(releaseView(rec, 'alice').file);
  assert.ok(releaseView(rec, 'bob').signatureFile);
});

test('nothing to approve when no line can be paid', async () => {
  const { store } = await demo();
  const fraud = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req.newIban;
  const r = await approveFile(store, `name;iban;amount;currency\nAcme;${fraud};48250.00;EUR`, 'alice', NOW);
  assert.equal(r.ok, false);
  assert.match(r.message!, /nothing to approve/);
});

test('one key per site; the page gets the public key only; "Set up demo" again clears the demo files', async () => {
  const { store, jira } = await demo();
  await signedSample(store);
  const csv = await approveFile(store, samplePaymentFile('csv'), 'alice', NOW);
  assert.ok(csv.ok);
  assert.ok((await approveRelease(store, csv.release.id, 'alice', LATER, 'demo-treasury')).ok);
  const fps = new Set((await store.listReleases()).map((r) => r.fingerprint));
  assert.equal(fps.size, 1);
  const page = await releasesPage(store, 'carol');
  assert.equal(page.key!.fingerprint, [...fps][0]);
  assert.equal(page.releases.length, 2);
  assert.doesNotMatch(JSON.stringify(page), /PRIVATE KEY/);
  assert.ok(await setupSite(store, jira, LATER));
  assert.equal((await store.listReleases()).length, 0);
  assert.equal((await store.getSigningKey())!.fingerprint, [...fps][0], 'the site keeps its key');
});

// The statement as signed, rebuilt with another key: what a forger would send with a changed file.
function resign(signatureFile: string, key: { privatePem: string; publicPem: string; fingerprint: string }, edit = (s: string) => s) {
  const statement = edit(signatureFile.split('\n-----END PAYMENT GATE STATEMENT-----')[0].replace('-----BEGIN PAYMENT GATE STATEMENT-----\n', ''));
  return ['-----BEGIN PAYMENT GATE STATEMENT-----', statement, '-----END PAYMENT GATE STATEMENT-----',
    '-----BEGIN ED25519 SIGNATURE (BASE64)-----', signText(statement, key.privatePem), '-----END ED25519 SIGNATURE (BASE64)-----', key.publicPem.trim()].join('\n');
}

test('Offline check without the app (scripts/verify-bank-file.mjs): the signed file passes; a changed copy, a changed statement or another key does not', async () => {
  const { store } = await demo();
  const r = await signedSample(store);
  const file = r.file!, sig = r.signatureFile!, fp = r.fingerprint!;
  const ok = verifyBankFile(file, sig);
  assert.ok(ok.ok, ok.reason);
  assert.equal(ok.fingerprint, fp);
  assert.ok(verifyBankFile(`\uFEFF${file.replace(/\n/g, '\r\n')}\r\n`, sig.replace(/\n/g, '\r\n'), fp.toLowerCase().replace(/ /g, '')).ok,
    'saved on Windows, and the key typed without spaces');
  assert.match(verifyBankFile(r.tampered!, sig).reason!, /not the signed file/);
  assert.match(verifyBankFile(file, sig.replace(/Payments: (\d+)/, (_m, n) => `Payments: ${Number(n) + 1}`)).reason!, /signature is not valid/);
  assert.match(verifyBankFile(file, 'hello').reason!, /not a Payment Gate signature file/);
  // A forger signs with a key of their own: the statement still names the site's key, so it fails...
  const other = newSigningKey();
  assert.match(verifyBankFile(file, resign(sig, other)).reason!, /names the key .* but another key signed it/);
  // ...unless they also rewrite that line. Then only comparing the key with the one the app shows catches it.
  const smart = resign(sig, other, (s) => s.replace(fp, other.fingerprint));
  assert.ok(verifyBankFile(file, smart).ok);
  assert.match(verifyBankFile(file, smart, fp).reason!, /Another key signed this/);
});

test('Offline check from the command line: exit code 0 for the signed file, 1 for a changed copy or another key, 2 for wrong arguments', async () => {
  const { store } = await demo();
  const r = await signedSample(store);
  const script = fileURLToPath(new URL('../scripts/verify-bank-file.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'pg-verify-'));
  try {
    const put = (name: string, text: string) => { const p = join(dir, name); writeFileSync(p, text); return p; };
    const file = put('payments.xml', r.file!), changed = put('changed.xml', r.tampered!), sig = put('signature.txt', r.signatureFile!);
    const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    const good = run(file, sig, '--fingerprint', r.fingerprint!);
    assert.equal(good.status, 0, good.stderr);
    assert.match(good.stdout, /^OK: this is exactly the file/);
    assert.match(good.stdout, /Payment Gate for Jira: file for the bank, signed/);
    const bad = run(changed, sig);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /^DO NOT UPLOAD: This is not the signed file/);
    assert.equal(run(file, sig, '--fingerprint', 'ABCD 1234 EF56 7890').status, 1);
    assert.equal(run(file).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
