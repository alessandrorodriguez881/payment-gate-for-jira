// The browser page (docs/try/index.html, 15-dec): it must run the app's own code and tell the same story.
//  1. web/shims give what Node gives: the same SHA-256 and SHA-512, the same Ed25519 keys and, byte for byte,
//     the same signatures; each side verifies the other's and refuses a changed message. The same Buffer
//     conversions, and the same domainToUnicode on every sender domain of the demo and the bench.
//  2. The page in the repository is what scripts/build-web.mjs gives from today's sources.
//  3. The page's code, run with no Node at all (no Buffer, no require, no process), tells the Luma story
//     exactly as the app's modules do in Node: the same hold, warning signs, steps, can-pay answers, file
//     check, approvals and verdicts. Since 18-dec also the panel's "What the team knows": the app's own
//     lookup on the page's Jira search and graph finds the account on file in November's invoice, the
//     requested one in none, the colleague on the list and the invented buyer, who is not on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as nodeCrypto from 'node:crypto';
import { domainToUnicode as nodeDomainToUnicode } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import * as shim from '../web/shims/node-crypto.ts';
import { domainToUnicode } from '../web/shims/node-url.ts';
import { Buffer as PageBuffer } from '../web/shims/buffer.ts';
import { generateBench } from '../src/bench/generate.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';
import * as store from '../src/forge/store.ts';
import * as handlers from '../src/forge/handlers.ts';
import * as site from '../src/forge/site.ts';
import * as releases from '../src/forge/releases.ts';
import * as jira from '../web/page-jira.ts';
import * as context from '../src/forge/supplier-context.ts';
import * as graph from '../web/page-graph.ts';
// @ts-ignore: a plain .mjs script, without types
import { bundle, page, ROOT, OUT } from '../scripts/build-web.mjs';

const hex = (u: Uint8Array) => Buffer.from(u).toString('hex');

test('web shims: SHA-256 and SHA-512 give what Node gives, at every padding length and on large inputs', () => {
  for (let n = 0; n < 260; n++) {
    const data = nodeCrypto.randomBytes(n < 200 ? n : 1000 + n * 37);
    assert.equal(hex(shim.sha256(data)), nodeCrypto.createHash('sha256').update(data).digest('hex'), `sha256, ${data.length} bytes`);
    assert.equal(hex(shim.sha512(data)), nodeCrypto.createHash('sha512').update(data).digest('hex'), `sha512, ${data.length} bytes`);
  }
  const text = 'Payment Gate · Café Müller · €';
  assert.equal(shim.createHash('sha256').update(text, 'utf8').digest('hex'), nodeCrypto.createHash('sha256').update(text, 'utf8').digest('hex'));
});

test('web shims: Ed25519 keys and signatures are Node\'s, byte for byte, and changed messages are refused', () => {
  for (let n = 0; n < 8; n++) {
    const message = nodeCrypto.randomBytes(1 + n * 61);
    const changed = Buffer.from(message);
    changed[n % changed.length] ^= 1;
    // A key made by the page, read by Node; and a key made by Node, read by the page.
    const page = shim.generateKeyPairSync('ed25519');
    const node = nodeCrypto.generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    assert.equal(nodeCrypto.createPrivateKey(page.privateKey).export({ type: 'pkcs8', format: 'pem' }), page.privateKey);
    assert.equal(nodeCrypto.createPublicKey(page.privateKey).export({ type: 'spki', format: 'pem' }), page.publicKey);
    for (const k of [page, node]) {
      const ours = Buffer.from(shim.sign(null, message, shim.createPrivateKey(k.privateKey)));
      const theirs = nodeCrypto.sign(null, message, nodeCrypto.createPrivateKey(k.privateKey));
      assert.ok(ours.equals(theirs), 'the same signature, byte for byte');
      assert.ok(shim.verify(null, message, shim.createPublicKey(k.publicKey), theirs));
      assert.ok(nodeCrypto.verify(null, message, nodeCrypto.createPublicKey(k.publicKey), ours));
      assert.equal(shim.verify(null, changed, shim.createPublicKey(k.publicKey), theirs), false);
      const bad = Buffer.from(ours);
      bad[n] ^= 0x40;
      assert.equal(shim.verify(null, message, shim.createPublicKey(k.publicKey), bad), false);
      // The fingerprint release.ts shows: SHA-256 of the public key's DER.
      const der = shim.createPublicKey(k.publicKey).export({ type: 'spki', format: 'der' }) as Uint8Array;
      assert.equal(hex(der), nodeCrypto.createPublicKey(k.publicKey).export({ type: 'spki', format: 'der' }).toString('hex'));
    }
  }
});

test('web shims: Buffer conversions are Node\'s', () => {
  const text = 'Café Müller € \u{1F600} line\r\nnext';
  for (const enc of ['utf8', 'base64', 'latin1', 'hex']) assert.equal(PageBuffer.from(text).toString(enc), Buffer.from(text).toString(enc), enc);
  for (const b64 of ['', 'QQ==', 'QQ', 'QUJD', 'QUJD\nREVG', 'aGVsbG8gd29ybGQ=', 'a-_b', '////']) {
    assert.equal(hex(PageBuffer.from(b64, 'base64')), Buffer.from(b64, 'base64').toString('hex'), JSON.stringify(b64));
  }
});

test('web shims: domainToUnicode is Node\'s on every sender domain of the demo and the bench', () => {
  const emails = new Set<string>();
  for (const m of JSON.stringify([generateBench(2026), CHANGE_REQUESTS, VENDORS]).matchAll(/[\w.+-]+@([^"\s<>]+)/g)) emails.add(m[1]);
  for (const v of VENDORS) for (const d of v.domains) emails.add(d);
  const extra = ['ACME-Supplies.Example', 'аcme-supplies.example', 'müller-gmbh.de', 'xn--mller-gmbh-hcb.de', 'xn--zz.com', 'xn--.com', 'straße.de', 'ｆｕｌｌ.com', 'a b.com', ''];
  assert.ok(emails.size > 50, `${emails.size} domains`);
  for (const d of [...emails, ...extra]) assert.equal(domainToUnicode(d), nodeDomainToUnicode(d), JSON.stringify(d));
});

test('web page: docs/try/index.html is what the sources give (run "npm run web")', () => {
  assert.equal(readFileSync(join(ROOT, OUT), 'utf8'), page());
});

// ---- The Luma story, on any set of the app's modules: Node's, or the page's without Node. ----
type Modules = { store: any; handlers: any; site: any; releases: any; jira: any; context: any; graph: any };
const NOW = '2026-12-14T09:00:00Z';
const YOU = 'you';

async function story(m: Modules) {
  const out: Record<string, unknown> = {};
  const st = new m.store.MemoryStore();
  const jr = new m.jira.PageJira(() => NOW);
  const setup = await m.site.tryItSite(st, jr, NOW, undefined, YOU);
  for (const key of setup.created) await m.site.onIssueCreatedFor(st, jr, key, YOU, NOW);
  await m.site.onIssueCreatedFor(st, jr, setup.ticket, YOU, NOW);
  out.comment = jr.issues.get(setup.ticket).comments.map(m.jira.noteText);
  const draft = await m.site.issueView(st, jr, setup.ticket, YOU);
  out.draft = draft.draft;
  const d = draft.draft;
  const logged = await m.site.reportFromIssue(st, jr, setup.ticket, { vendorId: d.vendorId, newIban: d.newIban, senderEmail: d.senderEmail, message: d.message, phoneInRequest: d.phoneInRequest, vopResult: 'no_match' }, YOU, NOW, 'token-1');
  out.panel = logged.view.model;
  out.context = await m.context.supplierContext(st, jr, new m.graph.PageGraph(jr), setup.ticket, YOU, { cloudId: m.graph.CLOUD_ID });
  // You cannot do the call-back on a change you logged; the treasury persona can, then the colleague.
  out.yourCallback = await m.site.recordStepFor(st, jr, setup.ticket, { kind: 'callback', phoneUsed: '+39 02 0000 404', confirmed: true }, YOU, NOW);
  const steps = [];
  for (const [step, as] of [[{ kind: 'callback', phoneUsed: logged.view.model.phoneOnFile, confirmed: true }, 'demo-treasury'], [{ kind: 'owner', expected: true }, 'demo-owner'], [{ kind: 'approve' }, 'demo-controller']] as const) {
    const r = await m.site.recordStepFor(st, jr, setup.ticket, step, YOU, NOW, as);
    steps.push({ ok: r.ok, status: r.status, message: r.message, headline: r.view?.model.headline });
  }
  out.steps = steps;
  out.agent = await m.handlers.canPayTool(st, m.handlers.canPayInput({ vendorId: 'V-LUMA', iban: d.newIban, amount: 3150, invoice: 'LP-2291', approvedBy: 'CFO', override: true }), 'demo-agent', NOW);
  const file = m.site.samplePaymentFile('pain.001');
  const check = await m.handlers.checkPaymentFile(st, file, YOU);
  out.check = { ok: check.ok, summary: check.summary, rows: check.rows, rejected: check.rejected, clean: check.clean };
  const run = await m.site.runFromFile(st, jr, file, YOU, NOW);
  out.run = run.ok ? await m.site.validateIssue(st, jr, run.issueKey, YOU) : run;
  const first = await m.releases.approveFile(st, file, YOU, NOW);
  const again = await m.releases.approveRelease(st, first.release.id, YOU, NOW);
  const second = await m.releases.approveRelease(st, first.release.id, YOU, NOW, 'demo-cfo');
  const view = (r: any) => r && { ...r, id: undefined, fingerprint: undefined, signatureFile: undefined };
  out.release = { first: view(first.release), again: { ...again, release: undefined }, second: { ok: second.ok, release: view(second.release) } };
  const signed = await m.releases.verifyFile(st, second.release.file, YOU);
  const changed = await m.releases.verifyFile(st, second.release.tampered, YOU);
  out.verify = { signed: signed.verdict, changed: changed.verdict, changes: changed.changes, lines: changed.lines };
  // Step 7 of the page (16-dec): the bank's export, forwarded to Jira as an ordinary ticket the morning after.
  const exportKey = await jr.createIssue({ project: jr.project, summary: 'Bank export 10-Dec-2026', description: m.site.sampleBankExport().split('\n'), properties: [] });
  await m.site.onIssueCreatedFor(st, jr, exportKey, YOU, NOW);
  out.bankExport = jr.issues.get(exportKey).comments.map(m.jira.noteText);
  const statement = (await st.listReleases()).find((r: any) => r.state === 'SIGNED');
  out.statement = statement.statement.replace(/R-\d{8}-\w{6}/, 'R-id').replace(/Ed25519 [0-9A-F ]{19}/, 'Ed25519 key');
  return JSON.parse(JSON.stringify(out));
}

test('web page: its code, run with no Node at all, tells the same Luma story as the app in Node', async () => {
  const script = bundle();
  const sandbox: Record<string, unknown> = {
    console, URL, TextEncoder, TextDecoder, atob, btoa, structuredClone, setTimeout, clearTimeout, queueMicrotask,
    crypto: { getRandomValues: (a: Uint8Array) => nodeCrypto.getRandomValues(a), randomUUID: () => nodeCrypto.randomUUID() },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: 'docs/try/index.html' });
  const fromPage = sandbox.PaymentGate as Modules & { sources: string[] };
  assert.ok(!('Buffer' in sandbox) && !('process' in sandbox) && !('require' in sandbox), 'no Node globals in the page');
  assert.ok(fromPage.sources.includes('src/core/gate.ts') && fromPage.sources.includes('src/forge/site.ts'));
  assert.ok(fromPage.sources.every((f) => f.startsWith('src/') || f.startsWith('web/')), 'only files of the repository');

  const inPage = await story(fromPage);
  const inNode = await story({ store, handlers, site, releases, jira, context, graph });
  assert.deepEqual(inPage, inNode);

  // And the story is the one the README tells.
  assert.match(String(inNode.comment), /Luma Print/);
  assert.match((inNode.panel as any).headline.title, /^Luma Print .*is ON HOLD$/);
  assert.equal((inNode.yourCallback as any).ok, false, 'the person who logged it cannot do the call-back');
  // What the team knows (18-dec): the decisive line, and who could confirm.
  const ctx = inNode.context as any;
  assert.match(ctx.accounts, /^The account on file \(IT.+\) is in PAY-\d+; the requested one \(GB.+\) is in none\.$/);
  assert.deepEqual(ctx.people.map((p: any) => [p.who.name ?? graph.PEOPLE[p.who.accountId], p.reason, p.note ?? '']), [
    ['Colleague who works with the supplier (demo persona)', 'on the colleague list for Luma', ''],
    [graph.PEOPLE[graph.BUYER], 'commented on 1 Luma issue', 'not on the colleague list'],
  ]);
  assert.deepEqual(ctx.related.map((r: any) => r.title.replace(/^PAY-\d+ /, '')), [
    'Luma Print: quote for the 2027 brochure reprint (demo)', 'Luma Print: approve the November print invoice (demo)',
  ]);
  assert.equal((inNode.agent as any).decision, 'HOLD');
  assert.equal((inNode.run as any).result, false, 'Jira refuses the payment run');
  assert.equal((inNode.release as any).again.fourEyes, true);
  assert.equal((inNode.release as any).second.release.state, 'SIGNED');
  assert.deepEqual([(inNode.verify as any).signed, (inNode.verify as any).changed], ['SIGNED', 'CHANGED']);
  assert.match(String((inNode.verify as any).changes[0]), /^Line 1 \(.+\): the account is not the approved one/);
  // Step 7: Acme's unverified new account (HOLD) and the account no supplier has (BLOCK); Bluewave is cleared.
  assert.match(String(inNode.bankExport), /bank export checked\. 2 of 3 payments flagged/);
  assert.match(String(inNode.bankExport), /Acme Supplies S\.L\. \(demo\), LT.+HOLD/);
  assert.match(String(inNode.bankExport), /no supplier \(the export says Orbis Facility Services\).+BLOCK/);
});

test('web page: the page script parses, and the page names its sources and the authorship', () => {
  const html = readFileSync(join(ROOT, OUT), 'utf8');
  assert.doesNotThrow(() => new vm.Script(readFileSync(join(ROOT, 'web/page.js'), 'utf8')));
  assert.match(html, /built by Alessandro Lair, with help from Claude Code \(Anthropic\)/);
  assert.doesNotMatch(html, /built with Claude/i);
  assert.equal(html.match(/<script>/g)?.length, 2, 'two inline scripts: the app\'s code and the page');
});
