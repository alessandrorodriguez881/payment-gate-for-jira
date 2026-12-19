// "For your auditor" (19-dec): one CSV with the events the app keeps, oldest first, with who did each
// step. Bank accounts stay masked, a person is their Atlassian account id, a demo persona is named, and a
// cell a spreadsheet would run as a formula starts with an apostrophe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/forge/store.ts';
import { importSuppliers, onChangeRequest, recordStep, setupDemo } from '../src/forge/handlers.ts';
import { approveFile, approveRelease } from '../src/forge/releases.ts';
import { samplePaymentFile } from '../src/forge/site.ts';
import { setAgentLimit } from '../src/forge/agent-limit.ts';
import { AUDIT_COLUMNS, AUDIT_RECENT, AUDIT_WHY, auditTrail, csvCell } from '../src/forge/audit.ts';
import { adminOnly } from '../src/forge/site.ts';
import type { JiraPort } from '../src/forge/jira.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';

const CLERK = '712020:0d5c8a0e-1234-4abc-9def-0123456789ab';
const TREASURY = '5b10ac8d82e05b22cc7d4ef5';
const ADMIN = '557058:11111111-2222-4333-8444-555555555555';
const at = (m: number) => `2026-12-19T09:${String(m).padStart(2, '0')}:00.000Z`;
const IMPORTED_IBAN = 'ES9121000418450200051332';

/** A CSV line split into cells (the cells here hold no line breaks). */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

async function busySite() {
  const store = new MemoryStore();
  await setupDemo(store, at(0));
  const acme = VENDORS.find((v) => v.id === 'V-ACME')!;
  const cr1 = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-1')!.req;
  await onChangeRequest(store, 'PAY-1', cr1, CLERK, at(1));
  const step = await recordStep(store, 'V-ACME', { kind: 'callback', phoneUsed: acme.phoneOnFile, confirmed: true }, TREASURY, at(2));
  assert.ok(step.ok);
  await importSuppliers(store, `id;name;country;email;iban;phone\nS-1;=HYPERLINK("http://x.example");ES;ap@real.example;${IMPORTED_IBAN};+34 600 000 000`, ADMIN, at(3));
  const first = await approveFile(store, samplePaymentFile('csv'), CLERK, at(4));
  assert.ok(first.ok);
  const second = await approveRelease(store, first.release.id, CLERK, at(5), 'demo-cfo');
  assert.ok(second.ok, 'message' in second ? second.message : '');
  assert.equal((await setAgentLimit(store, '10000', ADMIN, at(6))).ok, true);
  return store;
}

test('csvCell: a formula is never run by a spreadsheet, and commas and quotes stay in their cell', () => {
  assert.equal(csvCell('plain text'), 'plain text');
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('+34 600'), "'+34 600");
  assert.equal(csvCell('-5'), "'-5");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('a, b'), '"a, b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=HYPERLINK("http://x")'), `"'=HYPERLINK(""http://x"")"`);
  assert.equal(csvCell('two\nlines'), '"two\nlines"');

  // The fresh-eyes review of 19-dec: a formula behind spaces, and the full-width signs.
  assert.equal(csvCell(' =1+1'), "' =1+1");
  assert.equal(csvCell('\u00a0=1'), "'\u00a0=1");
  assert.equal(csvCell('\uFF1D1+1'), "'\uFF1D1+1");
  assert.equal(csvCell('\tx'), "'\tx");
  assert.equal(csvCell('a = b'), 'a = b', 'an equals sign inside the text is fine');
});

test('a payee name in the file that holds an account never puts it in the CSV; a stopped file says whose approval stopped it, and when', async () => {
  const store = new MemoryStore();
  await setupDemo(store, at(0));
  const blue = VENDORS.find((v) => v.id === 'V-BLUE')!;
  const first = await approveFile(store, `name;iban;amount;currency\nPay DE89 3704 0044 0532 0130 00 now;${blue.verifiedIban};100.00;EUR`, CLERK, at(1));
  assert.ok(first.ok && !first.already, JSON.stringify(first));
  // Bluewave goes on hold before the second approval, so the second check stops the file.
  const cr4 = CHANGE_REQUESTS.find((c) => c.req.id === 'CR-4')!.req;
  assert.equal((await onChangeRequest(store, 'PAY-9', { ...cr4, id: 'CR-NEW' }, CLERK, at(2))).ok, true);
  const second = await approveRelease(store, first.release.id, TREASURY, at(3));
  assert.ok(!second.ok && 'stopped' in second, JSON.stringify(second));

  const { csv } = await auditTrail(store);
  const flat = csv.replace(/\s/g, '');
  assert.ok(!flat.includes('DE89370400440532013000'), 'the account in the payee name is masked');
  assert.ok(!flat.includes(cr4.newIban.replace(/\s/g, '')), 'the requested account is masked');
  const stopped = csv.trimEnd().split('\n').map(cells).find((r) => /^Second approval refused/.test(r[3]));
  assert.ok(stopped, csv);
  assert.deepEqual([stopped[0], stopped[4], stopped[5]], [at(3), 'Atlassian account', TREASURY]);
  assert.match(stopped[3], /DE\S*/, 'the masked account is still named');
});

test('the audit trail: every event oldest first, with who did it; persons by account id, demo personas by name', async () => {
  const store = await busySite();
  const { csv, rows, recent } = await auditTrail(store);
  const lines = csv.trimEnd().split('\n');
  assert.equal(lines[0], AUDIT_COLUMNS.join(','));
  assert.equal(lines.length - 1, rows);
  const table = lines.slice(1).map(cells);
  assert.ok(table.every((r) => r.length === AUDIT_COLUMNS.length), 'six cells on every line');
  const times = table.map((r) => r[0]);
  assert.deepEqual(times, [...times].sort(), 'oldest first');

  const find = (re: RegExp) => table.find((r) => re.test(r[3]));
  const logged = find(/^Bank-detail change PAY-1 logged: supplier ON HOLD/)!;
  assert.deepEqual([logged[1], logged[4], logged[5]], ['Supplier', 'Atlassian account', CLERK]);
  assert.match(logged[2], /\(V-ACME\)$/);
  const callback = find(/^Call-back on the number on file: the supplier confirmed the change/)!;
  assert.deepEqual([callback[4], callback[5]], ['Atlassian account', TREASURY]);
  const approvals = table.filter((r) => r[1] === 'Payment file' && /^Approval \d of 2/.test(r[3]));
  assert.deepEqual(approvals.map((r) => [r[4], r[5]]), [['Atlassian account', CLERK], ['CFO (demo persona)', '']]);
  assert.ok(table.some((r) => r[1] === 'Payment file' && /^Signed for the bank \(key [0-9A-F ]+\)$/i.test(r[3]) && r[4] === 'Payment Gate (the app)'));
  const limits = table.filter((r) => r[1] === "AI agents' daily limit");
  assert.deepEqual(limits.map((r) => [r[3], r[4], r[5]]), [['0 → 25,000 ("Set up demo")', 'Set up demo', ''], ['25,000 → 10,000', 'Atlassian account', ADMIN]]);
  assert.ok(table.some((r) => r[3] === 'Demo supplier created' && r[4] === 'Demo setup'));

  // Bank accounts stay masked: no full account of the demo, of the request or of the import is in the file.
  const flat = csv.replace(/\s/g, '');
  for (const iban of [...VENDORS.map((v) => v.verifiedIban), ...CHANGE_REQUESTS.map((c) => c.req.newIban), IMPORTED_IBAN]) {
    assert.ok(!flat.includes(iban.replace(/\s/g, '')), `${iban.slice(0, 4)}… is masked`);
  }
  // The imported supplier's name is a formula: the cell starts with an apostrophe.
  assert.ok(csv.includes(`"'=HYPERLINK(""http://x.example"") (S-1)"`), 'the name cannot run as a formula');

  // The page: the newest events first, with the account id so Jira can show the name.
  assert.equal(recent.length, AUDIT_RECENT);
  assert.equal(recent[0].event, '25,000 → 10,000');
  assert.equal(recent[0].accountId, ADMIN);
  assert.ok(recent.every((e, i) => i === 0 || e.at <= recent[i - 1].at));
});

// 19-dec: the app's own identifiers went through the account mask with the free text, and a random one
// that looks like an account was masked: the key's fingerprint in about 1 run of `npm test` in 13, and a
// file id whose random part starts with 2 digits ("R-20261219-12…", 10 digits in a row). An auditor must
// be able to read them; a payee's account in a stopped file's note is still masked (the test above).
test("the app's own identifiers are never masked: a file id, its SHA-256 and the key's fingerprint that look like accounts", async () => {
  const store = new MemoryStore();
  await store.putRelease({
    id: 'R-20261219-123456', format: 'csv', text: 'name;iban;amount', sha256: `1234567890123456${'ab'.repeat(24)}`,
    payments: [{ line: 2, supplier: 'Acme Supplies', vendorId: 'V-ACME', iban: 'DE89370400440532013000', amount: 1250, currency: 'EUR' }],
    demo: false, approvals: [{ by: CLERK, at: at(1) }, { by: TREASURY, at: at(2) }],
    state: 'SIGNED', signedAt: at(2), fingerprint: 'DE12 3456 7890 1234',
  });
  const table = (await auditTrail(store)).csv.trimEnd().split('\n').slice(1).map(cells);
  assert.ok(table.every((r) => r[2] === 'Payment file R-20261219-123456'), 'the file id');
  assert.deepEqual(table.map((r) => r[3]), [
    'Approval 1 of 2 (1 payment, 1,250 EUR; SHA-256 1234567890123456)',
    'Approval 2 of 2 (1 payment, 1,250 EUR; SHA-256 1234567890123456)',
    'Signed for the bank (key DE12 3456 7890 1234)',
  ]);
});

test('a new site: only the header, and nothing to show', async () => {
  const empty = await auditTrail(new MemoryStore());
  assert.deepEqual(empty, { csv: `${AUDIT_COLUMNS.join(',')}\n`, rows: 0, recent: [] });
});

test('only a Jira admin can show the audit trail: it changes nothing, but it names every supplier and everyone who acted', async () => {
  const store = await busySite();
  const jira = { isAdmin: async (accountId: string) => accountId === ADMIN } as unknown as JiraPort;
  const show = (who: string) => adminOnly(jira, who, 'show the audit trail', () => auditTrail(store), AUDIT_WHY);
  const no = await show(CLERK);
  assert.deepEqual(no, { ok: false, adminOnly: true, message: 'Only a Jira admin can show the audit trail: it lists every supplier and everyone who acted on them. Ask a Jira admin to do it.' });
  const yes = await show(ADMIN);
  assert.ok('csv' in yes && yes.rows > 0);
  // The other admin-only actions keep their reason.
  const demo = await adminOnly(jira, CLERK, 'set up the demo', async () => 'done');
  assert.match((demo as { message: string }).message, /: it changes what the payment gate trusts\./);
});
