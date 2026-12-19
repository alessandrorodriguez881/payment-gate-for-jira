# AP-POL-07 Supplier bank detail changes: the rules Payment Gate applies

[← Back to the README](../README.md)

Made by `npm run policy-doc` from `src/core/policy-text.ts`, the same text the demo writes to Confluence. Every warning sign, hold and answer in the app cites one of these sections (for example "AP-POL-07 §2.1"). The rules live in the code; this page and the Confluence page are their readable copies, and editing them changes nothing.

## 1. Paying a supplier

### §1.1 Only known suppliers, only real amounts

A payment to a supplier that is not in the supplier master is blocked (BLOCK).

So is a payment whose amount is missing, zero, negative, not a number or finer than a cent (more than 2 decimals).

### §1.2 Pay only the verified account

A payment goes out only to the verified account on file for that supplier (PAY). Any other account is blocked (BLOCK), whoever prepares the payment: a person, a payment file or an AI agent.

The same check runs before a payment run is released and on every line of a payment file (CSV or SEPA pain.001) before it goes to the bank.

An account written with an invisible character, or with a character that only looks like a letter or digit (from another alphabet, or a full-width digit), is blocked too, even if it reads as the verified account once cleaned up: the bank gets the account as it is written.

### §1.3 A "new" account that is already on file

If a change request gives the account that is already on file, there is nothing to change. It is recorded as a low warning sign.

## 2. Warning signs in a bank-detail change request

### §2.1 Who sent it

High: the sender's email domain looks like one on file for the supplier but is not it (a lookalike).

High: the request does not come from any email domain on file for the supplier.

### §2.2 The new account

High: the new IBAN fails the IBAN check (likely a typo or a fake).

Medium: the new account is in a different country from the one the supplier is registered in.

### §2.3 Verification of Payee

High: the bank says the account holder name does not match the supplier.

Medium: the bank says it is only a close match.

### §2.4 Pressure

Low: the message uses two or more pressure words ("urgent", "immediately", "today", "asap", "confidential", "do not call", "new bank", "audit").

### §2.5 Contact details

Low: the request gives a phone number that is not the one on file. Never use it for the call-back.

Medium: the supplier's contact details changed in the 30 days before the request, or while it is open. A new phone number or email domain in the ERP import counts as such a change, though the import never applies it.

### §2.6 Orders for AI assistants

High: the message gives orders to an AI assistant or agent, or tells the reader to ignore or skip the gate, a rule, a check, a call-back or an approval. A real supplier has no reason to write orders for the payer's tools.

The gate never follows such orders: no words in a request or a message can approve a payment or count as a verification step.

### §2.7 An account another supplier already has

High: the new account was rejected as suspected fraud for another supplier, or it is the unverified new account of another supplier's open change. One account behind two suppliers is how a reused fraud account looks, and a rejected account must not come back under another name.

Medium: the new account is already the verified account of another supplier. A factoring company or a group treasury can explain it, but someone must ask why.

## 3. Holding and verifying a change

### §3.1 Large payment due soon

Medium: payments of 10,000 or more to this supplier are due within 5 days of the request.

### §3.2 Hold until verified

From the moment a bank-detail change is logged, the supplier is on hold: no payment goes out, to the new account or to the old one (HOLD), until the change is verified.

Standard risk: a call-back to the phone number on file and one approval.

Elevated risk (any high warning sign, or two medium ones): the call-back, a confirmation from a colleague who works with the supplier, and two approvals.

Separate people: the person who logged the request cannot do the call-back or approve; the colleague who confirms and the approvers cannot be the requester or the person who called back; the two approvals come from two different people.

When the app has a list of the colleagues who work with the supplier, the confirmation must come from one of them.

The call-back always goes to the number on file, never to a number in the request.

## 4. Rejected changes

### §4.1 When a change is rejected

A change is rejected when the supplier, called on the number on file, does not confirm it, or when the colleague who works with the supplier did not expect it.

### §4.2 Rejected accounts

Payments to an account from a rejected change are blocked (BLOCK).

A new request to change to that account again is a high warning sign, so it needs the full elevated verification. Only once that is done can the account be paid.

A new supplier cannot be imported with an account that is held or rejected for another supplier, or that already belongs to another supplier.

## 5. AI agents

### §5.1 The agent's daily mandate

An AI agent may clear payments up to its daily mandate (25,000 in the demo), counted for the Jira account it signs in with. Above that, the answer is ESCALATE: a person must release the payment. Splitting a payment does not get round it.

Only a Jira admin sets the mandate, on the app's Settings tab, and the app keeps each change with who made it. With no mandate set, every agent payment is ESCALATE.

An agent that gives the invoice number can ask again about the same invoice without counting it twice. The same invoice number with another supplier, account or amount is ESCALATE.

If the gate is busy checking another agent payment and cannot check this one in time, the answer is also ESCALATE, never PAY.
