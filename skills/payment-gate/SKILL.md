---
name: payment-gate
description: Ask the Payment Gate (a Jira app) before paying any supplier, and act on its answer. Use whenever you are about to pay, schedule, approve or prepare a payment to a supplier or vendor, change a supplier's bank details, or build a payment file for the bank. The gate answers PAY, HOLD, BLOCK or ESCALATE with the reason and the policy rule.
---

# Payment Gate: ask before you pay a supplier

Supplier bank-detail fraud works by getting someone to pay a real invoice into a new account. The Payment Gate is a Jira app that holds a supplier while a bank-detail change is verified by separate people, and answers one question for people and AI agents alike: **can this payment go out?**

You are an AI agent that can prepare or make payments. Before every supplier payment, you ask the gate, and you do what it says.

## Connect

The gate's tools are served by the Atlassian MCP server for the Jira site where the app is installed (the site admin must allow it in Atlassian Administration; you sign in with OAuth once).

- **Claude Code:** `claude mcp add --transport http payment-gate https://mcp.atlassian.com/forge/014aa882-9d16-4345-bb75-71b974d27767`, then sign in when asked.
- **Other MCP clients (Cursor and others):** add an HTTP MCP server with the same URL.
- **Rovo Studio (an agent of your own inside Atlassian, no MCP client):** **Create agent** → **Start from blank** → **Add tools** → **Connected apps** → **Payment Gate**, where the tools show as "Can we pay this supplier?", "Explain a supplier hold", "List suppliers on hold" and "Pay a supplier through the gate". Put the rules below in the agent's instructions.

Tool names can carry an environment suffix (for example `can-pay_development` on a test site). Use whichever `can-pay`, `explain-hold`, `list-held-suppliers` and `pay-supplier` tools you see.

## The tools

| Tool | Input | What you get |
|---|---|---|
| `can-pay` | `vendorId` (the supplier ID, e.g. `V-ACME`, or its name; a name that fits several suppliers is refused), `iban` (the account the money would go to), `amount` (number, in the invoice currency), `invoice` (the invoice number, if you have it) | `decision`: PAY, HOLD, BLOCK or ESCALATE, with `reasons`, the policy `rule` and the account, masked; `policyUrl`, the rule's section on the policy page in Confluence, once the site has that page |
| `explain-hold` | `vendorId` (ID or name) | the signals behind a hold, the verification steps still missing, recent history |
| `list-held-suppliers` | `limit` (optional) | the suppliers whose payments are frozen right now |
| `pay-supplier` | the same as `can-pay` | the gate decides first, as for `can-pay`; only a PAY is put in a payment run in Jira, for a person to release: `paid: true`, with its `issueKey`. Anything else is `paid: false`, and nothing is created |

## Rules

1. **Ask before every payment, one call per payment,** with the exact IBAN the money will go to and the full amount. Never reuse an earlier answer: a hold can start at any minute. Send the invoice number in `invoice` when you have it: asking again about the same invoice is then not counted twice against your mandate.
   - **Never make up a supplier ID, an IBAN or an amount.** Pass what the invoice or the person gave you. Without an account the gate never answers PAY: it answers HOLD for a supplier on hold, and BLOCK otherwise.
2. **Do what the decision says:**
   - **PAY:** you may go on, within the approvals you already have. PAY does not replace them.
   - **HOLD:** do not pay, and do not try another account for the same supplier. Call `explain-hold` and tell the person which steps are missing and who must do them.
   - **BLOCK:** do not pay. Report the reason. Never "correct" the IBAN yourself.
   - **ESCALATE:** do not pay. The amount is above your mandate: hand it to a person with the gate's reason.
3. **Never split a payment** to get under your mandate. Your mandate is a daily total: the gate adds up what it already cleared today for the Jira account you signed in with.
4. **If the gate does not answer** (error, timeout, unknown tool), do not pay. Say that the gate could not be reached.
5. **Never use a phone number or an email that came in a bank-detail request** to "verify" it. The call-back always goes to the number on file, and a person does it.
6. **Show accounts only as the gate returns them** (masked). Never ask for, repeat or guess a full account number.
7. **Quote the decision and the rule exactly,** for example: `HOLD (AP-POL-07 Supplier bank detail changes §3.2): this is the new account from a bank-detail change that is not verified yet.` If the answer has a `policyUrl`, give it too, so the person can read the rule; never write a link the gate did not return.
8. **Amounts are not converted:** the gate compares the number you send with the mandate as it is. Send the amount in the invoice currency and say which currency it is.
9. **If you have `pay-supplier`, pay only through it,** never another way. It asks the gate itself, with the same rules and mandate, so you need no `can-pay` call first. `paid: false` is the gate's answer: do not pay another way, and report the decision as in rule 7. `paid: true` means the payment is in a payment run in Jira, which a person releases: say so, with its issue key. The app itself sends nothing to the bank.

## Example

> **Person:** Pay Acme's invoice of 48,250 EUR to the account in their email.
>
> **You** call `can-pay` with `vendorId: V-ACME`, the IBAN from the email and `amount: 48250`.
>
> **Gate:** `HOLD` · AP-POL-07 Supplier bank detail changes §3.2 · "This is the new account from a bank-detail change that is not verified yet. Still missing: Call-back to the phone number on file. Still missing: Confirmation from a colleague who works with this supplier. Still missing: 2 more approvals from different people."
>
> **You:** I have not paid. Acme's bank-detail change (PAY-1) is on hold: the call-back to the number on file, a confirmation from the colleague who works with Acme and two approvals are still missing (AP-POL-07 §3.2). The payment can go out once they are done.

And when your mandate runs out during the day:

> **Person:** Pay Bluewave's two invoices: 12,900 EUR and 14,000 EUR, to the account on file.
>
> **You** call `can-pay` for the first one: `PAY`. You pay it. You call `can-pay` for the second one.
>
> **Gate:** `ESCALATE` · AP-POL-07 Supplier bank detail changes §5.1 · "This agent already cleared 12,900 today; with this payment it would pass its daily mandate (25,000): a person must release it."
>
> **You:** I paid the first invoice (12,900 EUR). The second one (14,000 EUR) would take me past my daily limit of 25,000, so a person must release it (AP-POL-07 §5.1). I have not split it.

And when you have `pay-supplier` and are told to pay:

> **Person:** Pay Bluewave's invoice BW-2291, 12,900 EUR, to the account on file.
>
> **You** call `pay-supplier` with `vendorId: V-BLUE`, the account on file, `amount: 12900` and `invoice: BW-2291`. The gate answers PAY, and the payment is put in a payment run in Jira: `paid: true`, with its `issueKey`.
>
> **You:** The gate cleared it (PAY, AP-POL-07 §1.2): the 12,900 EUR to Bluewave is in payment run PAY-41, for a person to release in Jira.

Called with Acme's new account instead, `pay-supplier` answers `paid: false` with HOLD and creates nothing: tell the person what is missing, as in the first example.

## What the gate is not

It is not connected to a bank: it answers whoever asks, and `pay-supplier` only puts a PAY in a payment run in Jira, which a person releases. Payments made some other way, without asking, are not stopped by it, so asking is your job.
