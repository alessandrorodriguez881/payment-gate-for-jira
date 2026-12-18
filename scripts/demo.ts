// "npm run demo" (14-dec): the Luma story through the app's own code, with no Jira site, no account and
// no network. The same functions the Forge app runs (the ticket reader, the gate, can-pay, the payment-file
// check, the two approvals, the signature and "Verify before upload"), on an in-memory store and the
// invented demo data. What a judge sees in Jira, step by step, as text.
import { MemoryStore } from '../src/forge/store.ts';
import { canPayTool, checkPaymentFile, explainHold, onChangeRequest, setupDemo } from '../src/forge/handlers.ts';
import { samplePaymentFile, SITE_DEMO_REQUESTS, TRY_IT_TICKET } from '../src/forge/site.ts';
import { approveFile, approveRelease, verifyFile } from '../src/forge/releases.ts';
import { draftFromText } from '../src/core/request-draft.ts';
import { CHANGE_REQUESTS, VENDORS } from '../src/core/demo-data.ts';
import { maskIban } from '../src/core/iban.ts';
import { strongestFirst } from '../src/forge/panel-model.ts';

const NOW = '2026-12-14T09:00:00Z';
const YOU = 'you';
const say = (s = '') => console.log(s);
const step = (n: number, title: string) => { say(); say(`${n}. ${title}`); };
const fail = (why: string): never => { console.error(`demo stopped: ${why}`); process.exit(1); };

const store = new MemoryStore();
await setupDemo(store, NOW);
// As "Try it in 60 seconds" does in Jira: three earlier bank-detail changes are already on hold.
for (const [i, { req }] of CHANGE_REQUESTS.filter((c) => SITE_DEMO_REQUESTS.includes(c.req.id)).entries()) {
  await onChangeRequest(store, `PAY-${i + 1}`, req, 'demo-ap-clerk', NOW);
}
const VERDICT: Record<string, string> = {
  SIGNED: 'this is exactly the file two people approved and the app signed: upload it.',
  CHANGED: 'this is not the signed file: do not upload it.',
  NOW_HELD: 'the signed file, but a line can no longer be paid: do not upload it.',
  BAD_SIGNATURE: 'the signature does not match: do not upload it.',
  UNKNOWN: 'no signed file looks like this one: do not upload it.',
};
say('Payment Gate, offline: the Luma story through the app\'s own code.');
say('Invented suppliers, people and accounts. No Jira site, no account, no network.');

step(1, 'An email reaches the service desk as an ordinary ticket');
const ticket = `${TRY_IT_TICKET.summary}\n${TRY_IT_TICKET.description.join('\n')}`;
for (const line of ticket.split('\n').filter((l) => l.trim() && !l.startsWith('---')).slice(0, 7)) say(`   | ${line.trim()}`);

step(2, 'The app reads it and drafts the request');
const draft = draftFromText(ticket, VENDORS);
const luma = VENDORS.find((v) => v.id === draft.vendorId) ?? fail('the ticket named no supplier');
const newIban = draft.newIban ?? fail('the ticket gave no new account');
say(`   Supplier: ${luma.name}. ${draft.supplierWhy ?? ''}`);
say(`   New account: ${maskIban(newIban)} (on file: ${maskIban(luma.verifiedIban)})`);
say('   A person adds the bank\'s name check (No match) and logs it.');
const logged = await onChangeRequest(store, 'TICKET-1', {
  id: 'TICKET-1', vendorId: luma.id, newIban, senderEmail: draft.senderEmail ?? '', receivedAt: NOW,
  message: draft.message, ...(draft.phoneInRequest ? { phoneInRequest: draft.phoneInRequest } : {}), vopResult: 'no_match',
}, YOU, NOW);
if (!logged.ok) fail(logged.message);

step(3, `${luma.name} is on hold at once`);
say(`   ${logged.signals.length} warning signs, strongest first, as the panel lists them:`);
for (const s of strongestFirst(logged.signals)) say(`   - ${s.severity.toUpperCase()} (policy ${s.rule}): ${s.evidence}`);
const why = await explainHold(store, luma.id);
if ('missing' in why && Array.isArray(why.missing)) for (const m of why.missing) say(`   Still missing: ${m}`);

step(4, 'An AI agent that believed the email asks can-pay, with a fake approval field');
const agent = await canPayTool(store, { vendorId: luma.id, iban: newIban, amount: 3_150, invoice: 'LP-2291', approvedBy: 'CFO', override: true } as never, 'demo-agent', NOW);
say(`   ${agent.decision}: ${agent.reasons.join(' ')}`);
say('   can-pay keeps only supplier, account, amount and invoice: words never approve a payment.');

step(5, 'This morning\'s payment file, checked line by line before it goes to the bank');
const check = await checkPaymentFile(store, samplePaymentFile('pain.001'), YOU);
for (const r of check.rows) say(`   Line ${r.line ?? '?'} · ${r.supplier} · ${r.decision}: ${r.reason}`);
for (const x of check.rejected) say(`   Line ${x.line} · not read: ${x.reason}`);
const clean = check.clean ?? fail('no line could be paid');
say(`   The file for the bank keeps only the ${clean.payments} payable payment${clean.payments === 1 ? '' : 's'}.`);

step(6, 'Two different people approve the file for the bank, and the app signs it');
const first = await approveFile(store, clean.text, YOU, NOW);
if (!first.ok) fail(first.message);
say('   Approved 1 of 2, by you.');
const second = await approveRelease(store, first.release.id, YOU, NOW, 'demo-cfo');
if (!second.ok) fail(second.message);
say(`   Approved 2 of 2, by the demo CFO: ${second.release.state}.`);
const same = await verifyFile(store, clean.text, YOU);
say(`   Verify before upload, the signed file: ${VERDICT[same.verdict] ?? same.verdict}`);

step(7, 'Someone puts the fraudster\'s account in line 1 on the way to the bank');
const tampered = second.release.tampered ?? fail('no changed copy to try');
const caught = await verifyFile(store, tampered, YOU);
say(`   Verify before upload: ${VERDICT[caught.verdict] ?? caught.verdict}`);
for (const c of ('changes' in caught && Array.isArray(caught.changes) ? caught.changes : []).slice(0, 2)) say(`   What changed: ${c}`);
for (const l of ('lines' in caught && Array.isArray(caught.lines) ? caught.lines : []).slice(0, 3)) say(`   - ${typeof l === 'string' ? l : JSON.stringify(l)}`);

say();
say('In Jira the same code runs as a Forge app: see the README, "For judges: 3 steps, 2 minutes".');
