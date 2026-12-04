# Payment Gate for Jira: the Marketplace listing (draft 1, 1 December 2026)

Text to paste into Atlassian's listing form when the listing is submitted, which needs Alessandro's written yes. `npm test` checks every field against its limit (`test/listing.test.ts`). His public details, given on 4-dec: the publisher name (Alessandro Lair), the support email, and the README and privacy policy in the public repository.

We list a **copy** of the app (`scripts/marketplace-copy.mjs`), never the app the judges install: "Once you've listed an app on the Marketplace, you won't be able to distribute the app via the developer console".

## App details

### App name (max 60)
```text
Payment Gate for Jira
```

### Tagline (max 130)
```text
Hold a supplier when its bank details change, verify by call-back, and block payment runs that would pay the wrong account.
```

### Summary (max 250)
```text
When someone asks to change a supplier's bank account, Payment Gate puts the supplier on hold, lists the warning signs and asks for a call-back to the phone on file. People, Rovo and AI agents ask the same gate before they pay.
```

## Highlights (exactly 3)

Screenshots: 1840 × 900 px, plus a 580 × 330 crop of each (`marketplace/art/`).

### Highlight 1 title (max 50)
```text
Hold the supplier until the change is verified
```

### Highlight 1 text (max 220)
```text
A bank-detail change becomes a Jira issue. The gate lists the warning signs, each linked to your payment policy in Confluence, and keeps the supplier on hold until the call-back and approvals are done.
```

### Highlight 1 caption (max 220)
```text
The issue panel on a bank-detail change: why the supplier is on hold, the verification steps still missing and who can do each one.
```

### Highlight 2 title (max 50)
```text
Block a payment run that is not payable
```

### Highlight 2 text (max 220)
```text
Check a CSV or SEPA pain.001 payment file before it goes to the bank: every line gets PAY, HOLD or BLOCK. A workflow validator stops a payment run from moving to Done while any line is not payable.
```

### Highlight 2 caption (max 220)
```text
A payment run checked line by line: a line to a supplier on hold, or to an account that no supplier has, is blocked.
```

### Highlight 3 title (max 50)
```text
One answer for people, Rovo and AI agents
```

### Highlight 3 text (max 220)
```text
The Payment Gate agent in Rovo explains why a supplier is on hold. AI agents ask the same can-pay check through Atlassian's MCP server, with a daily limit per agent: above it, a person must release the payment.
```

### Highlight 3 caption (max 220)
```text
Asked "Can we pay Acme Supplies today?", the Payment Gate agent answers with the gate's decision, what is still missing and the policy rule.
```

## More details

### More details (max 1000)
```text
Payment Gate is a payment control for accounts payable teams that work in Jira. A fraudster poses as a supplier and asks to change its bank account just before a big invoice is due. The bank's name check does not tell you whether the supplier really asked.

- A bank-detail change becomes a Jira issue, from the app's form or from any integration.
- The gate reads the warning signs: look-alike sender domains, the IBAN checksum and country, the Verification of Payee result, a big payment due soon, pressure words and a new phone number.
- The supplier stays on hold until the call-back to the phone on file and the approvals are done. The server enforces separation of duties.
- Payment files (CSV or SEPA pain.001) and payment runs are checked line by line.
- Rules decide; language models only explain.

The app runs on Atlassian and sends no data outside it. Press "Set up demo" on the app's page to try it with invented suppliers.
```

### Release summary (max 80)
```text
First release: supplier holds, payment-run checks, a Rovo agent and MCP tools.
```

### Release notes (max 1000)
```text
Payment Gate for Jira Cloud. Holds a supplier while a bank-detail change is verified, with a call-back to the phone on file and separation of duties checked on the server. Checks CSV and SEPA pain.001 payment files and payment runs line by line; a workflow validator blocks a run that is not payable. Includes the Payment Gate agent for Rovo and the can-pay, explain-hold and list-held-suppliers tools for MCP clients, which stay off until a site admin turns them on.
```

## Support and legal

| Field | Value |
|---|---|
| Support contact | [email removed] |
| Response time | We reply within 3 business days (Madrid time). |
| Documentation | https://github.com/alessandrorodriguez881/payment-gate-for-jira#readme |
| Privacy policy | https://github.com/alessandrorodriguez881/payment-gate-for-jira/blob/main/PRIVACY.md |
| EULA | Atlassian's standard one (🔬 pick it in the form) |
| Pricing | Free |
| Product | Jira Cloud. Confluence is optional: it only holds the policy page (🔬 check whether the form asks for Confluence too, because of the Confluence scopes) |
| Categories and keywords | ❓ in the form. 💡 security, finance, workflow; keywords: payments, fraud, accounts payable, bank details, supplier, approval, Rovo, MCP |

## Privacy and security tab

Not required, but Atlassian says a missing tab slows the review.

### Answers
- **Where the app keeps data:** only in Atlassian. The app writes Jira issues and issue properties, Forge storage (key-value store) and, only if someone presses "Set up demo", one Confluence page. It has no back end of its own and no egress: it sends no data outside Atlassian (Runs on Atlassian).
- **Personal data it processes:** the Atlassian account IDs of the people who record each verification step, with the time; supplier contact details on file (email domains, phone numbers); bank accounts, which can be personal data when the supplier is a sole trader. The issue properties that the app writes carry masked bank accounts only; the full account stays in Forge storage.
- **Third parties and sub-processors:** none. Rovo is an Atlassian service. MCP clients are chosen by the customer, and the app's MCP tools stay off until a site admin turns them on.
- **Who at the vendor can read customer data:** nobody. The app has no way to read a customer's storage. The app logs hold short technical lines (an issue key, the gate's result, or a short error that can include a supplier name), shown to the developer under Atlassian's rules for app logs.
- **Retention:** until the customer deletes the data or uninstalls the app. After an uninstall, Atlassian deletes the app's storage under its Forge rules (🔬 check the period before submitting).
- **Data residency:** 🔬 check what Atlassian says for an app that only uses Forge storage, before answering.
- **Authentication and authorization:** handled by Forge. The admin-only actions (supplier import, "Set up demo") are checked on the server as the person who pressed the button.
- **AI:** the app itself calls no language model. Rules decide; the Rovo agent (Atlassian's Rovo) only explains the gate's answer.
- **Security contact:** [email removed].

### Why each scope
| Scope | Why the app needs it |
|---|---|
| `read:jira-work` | Read the bank-detail change requests and payment runs it checks, with the issue properties that link them to the gate, and find a project for the demo. |
| `write:jira-work` | Create issues: a reported bank-detail change, a payment run made from a checked file, the demo issues. Write the gate's issue properties, with masked accounts only. |
| `storage:app` | Keep the supplier records, the verified and pending bank accounts, the verification steps, the payment runs and the daily limit of each agent. |
| `read:space:confluence` | Find a space for the payment policy page. |
| `read:page:confluence` | Read the policy page, so each warning sign links to its section. |
| `write:page:confluence` | Write the payment policy page when an admin presses "Set up demo". |
