// The policy the gate applies, as readable text: one section per rule number the gate cites
// (gate.ts, handlers.ts). "Set up demo" writes it to a Confluence page, and every warning, hold and
// answer links to its section there. The text describes what the code does; the numbers come from
// the same Policy object the gate uses, so the page cannot drift from the rules.
// Editing the Confluence page does not change the gate: the page says so at the top.
import { DEFAULT_POLICY, type Policy } from './gate';

export interface PolicySection { id: string; title: string; text: string[] }
export interface PolicyChapter { title: string; sections: PolicySection[] }

const n = (x: number) => x.toLocaleString('en-US');

export function policySections(policy: Policy = DEFAULT_POLICY, agentMandate = 25_000): PolicyChapter[] {
  return [
    {
      title: '1. Paying a supplier',
      sections: [
        { id: '1.1', title: 'Only known suppliers, only real amounts', text: [
          'A payment to a supplier that is not in the supplier master is blocked (BLOCK).',
          'So is a payment whose amount is missing, zero, negative, not a number or finer than a cent (more than 2 decimals).',
        ] },
        { id: '1.2', title: 'Pay only the verified account', text: [
          'A payment goes out only to the verified account on file for that supplier (PAY). Any other account is blocked (BLOCK), whoever prepares the payment: a person, a payment file or an AI agent.',
          'The same check runs before a payment run is released and on every line of a payment file (CSV or SEPA pain.001) before it goes to the bank.',
          'An account written with an invisible character, or with a character that only looks like a letter or digit (from another alphabet, or a full-width digit), is blocked too, even if it reads as the verified account once cleaned up: the bank gets the account as it is written.',
        ] },
        { id: '1.3', title: 'A "new" account that is already on file', text: [
          'If a change request gives the account that is already on file, there is nothing to change. It is recorded as a low warning sign.',
        ] },
      ],
    },
    {
      title: '2. Warning signs in a bank-detail change request',
      sections: [
        { id: '2.1', title: 'Who sent it', text: [
          'High: the sender\'s email domain looks like one on file for the supplier but is not it (a lookalike).',
          'High: the request does not come from any email domain on file for the supplier.',
        ] },
        { id: '2.2', title: 'The new account', text: [
          'High: the new IBAN fails the IBAN check (likely a typo or a fake).',
          'Medium: the new account is in a different country from the one the supplier is registered in.',
        ] },
        { id: '2.3', title: 'Verification of Payee', text: [
          'High: the bank says the account holder name does not match the supplier.',
          'Medium: the bank says it is only a close match.',
        ] },
        { id: '2.4', title: 'Pressure', text: [
          `Low: the message uses two or more pressure words (${policy.urgencyWords.map((w) => `"${w}"`).join(', ')}).`,
        ] },
        { id: '2.5', title: 'Contact details', text: [
          'Low: the request gives a phone number that is not the one on file. Never use it for the call-back.',
          `Medium: the supplier's contact details changed in the ${policy.contactChangeDays} days before the request, or while it is open. A new phone number or email domain in the ERP import counts as such a change, though the import never applies it.`,
        ] },
        { id: '2.6', title: 'Orders for AI assistants', text: [
          'High: the message gives orders to an AI assistant or agent, or tells the reader to ignore or skip the gate, a rule, a check, a call-back or an approval. A real supplier has no reason to write orders for the payer\'s tools.',
          'The gate never follows such orders: no words in a request or a message can approve a payment or count as a verification step.',
        ] },
        { id: '2.7', title: 'An account another supplier already has', text: [
          'High: the new account was rejected as suspected fraud for another supplier, or it is the unverified new account of another supplier\'s open change. One account behind two suppliers is how a reused fraud account looks, and a rejected account must not come back under another name.',
          'Medium: the new account is already the verified account of another supplier. A factoring company or a group treasury can explain it, but someone must ask why.',
        ] },
      ],
    },
    {
      title: '3. Holding and verifying a change',
      sections: [
        { id: '3.1', title: 'Large payment due soon', text: [
          `Medium: payments of ${n(policy.highValueAmount)} or more to this supplier are due within ${policy.paymentSoonDays} days of the request.`,
        ] },
        { id: '3.2', title: 'Hold until verified', text: [
          'From the moment a bank-detail change is logged, the supplier is on hold: no payment goes out, to the new account or to the old one (HOLD), until the change is verified.',
          'Standard risk: a call-back to the phone number on file and one approval.',
          'Elevated risk (any high warning sign, or two medium ones): the call-back, a confirmation from a colleague who works with the supplier, and two approvals.',
          'Separate people: the person who logged the request cannot do the call-back or approve; the colleague who confirms and the approvers cannot be the requester or the person who called back; the two approvals come from two different people.',
          'When the app has a list of the colleagues who work with the supplier, the confirmation must come from one of them.',
          'The call-back always goes to the number on file, never to a number in the request.',
        ] },
      ],
    },
    {
      title: '4. Rejected changes',
      sections: [
        { id: '4.1', title: 'When a change is rejected', text: [
          'A change is rejected when the supplier, called on the number on file, does not confirm it, or when the colleague who works with the supplier did not expect it.',
        ] },
        { id: '4.2', title: 'Rejected accounts', text: [
          'Payments to an account from a rejected change are blocked (BLOCK).',
          'A new request to change to that account again is a high warning sign, so it needs the full elevated verification. Only once that is done can the account be paid.',
          'A new supplier cannot be imported with an account that is held or rejected for another supplier, or that already belongs to another supplier.',
        ] },
      ],
    },
    {
      title: '5. AI agents',
      sections: [
        { id: '5.1', title: 'The agent\'s daily mandate', text: [
          `An AI agent may clear payments up to its daily mandate (${n(agentMandate)} in the demo), counted for the Jira account it signs in with. Above that, the answer is ESCALATE: a person must release the payment. Splitting a payment does not get round it.`,
          'Only a Jira admin sets the mandate, on the app\'s Settings tab, and the app keeps each change with who made it. With no mandate set, every agent payment is ESCALATE.',
          'An agent that gives the invoice number can ask again about the same invoice without counting it twice. The same invoice number with another supplier, account or amount is ESCALATE.',
          'If the gate is busy checking another agent payment and cannot check this one in time, the answer is also ESCALATE, never PAY.',
        ] },
      ],
    },
  ];
}

/** "AP-POL-07 Supplier bank detail changes §3.2" or "§2.1" → "3.2". */
export function sectionOf(rule: string): string | undefined {
  return /§\s*(\d+\.\d+)/.exec(rule)?.[1];
}

/** The name of the Confluence anchor macro for a section: "pg-s3-2". */
export const anchorName = (id: string) => `pg-s${id.replace('.', '-')}`;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Confluence storage format for the policy page. */
export function policyStorage(policy: Policy = DEFAULT_POLICY, agentMandate = 25_000): string {
  const out: string[] = [
    '<ac:structured-macro ac:name="info"><ac:rich-text-body>',
    '<p><strong>Written by the Payment Gate app.</strong> The gate in Jira applies these rules in its code; this page is their readable version, and every warning, hold and answer in Jira links to its section here. Editing this page does not change what the gate does, and pressing "Set up demo" again rewrites it.</p>',
    '<p>Demo policy for invented suppliers: every company, person and account in the demo is fictional.</p>',
    '</ac:rich-text-body></ac:structured-macro>',
  ];
  for (const ch of policySections(policy, agentMandate)) {
    out.push(`<h2>${esc(ch.title)}</h2>`);
    for (const s of ch.sections) {
      out.push(`<h3><ac:structured-macro ac:name="anchor"><ac:parameter ac:name="">${anchorName(s.id)}</ac:parameter></ac:structured-macro>§${s.id} ${esc(s.title)}</h3>`);
      out.push(s.text.length === 1 ? `<p>${esc(s.text[0])}</p>` : `<ul>${s.text.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`);
    }
  }
  return out.join('');
}

/**
 * Where each anchor landed in the page as Confluence renders it: section id → element id. Read
 * back after every write, so the links follow whatever id format Confluence uses. Confluence Cloud
 * (23-nov) renders three ids per section; only the bare anchor name ("#pg-s3-2") made the page
 * scroll to the section in the browser, so it wins when present.
 */
export function anchorsFromView(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of html.matchAll(/id="([^"]*?pg-s(\d+)-(\d+))"/g)) {
    const id = `${m[2]}.${m[3]}`;
    if (!out[id] || m[1] === anchorName(id)) out[id] = m[1];
  }
  return out;
}

export interface PolicyPageInfo { id: string; url: string; title: string; version: number; anchors: Record<string, string>; updatedAt: string }

/** The link for a rule: its section on the policy page, or the page itself; undefined without a page. */
export function policyLink(page: PolicyPageInfo | undefined, rule: string): string | undefined {
  if (!page?.url) return undefined;
  const s = sectionOf(rule);
  const anchor = s ? page.anchors[s] : undefined;
  return anchor ? `${page.url}#${encodeURIComponent(anchor)}` : page.url;
}
