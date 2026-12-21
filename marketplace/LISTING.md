# Payment Gate for Jira: the Marketplace listing (draft 3, 14 December 2026)

Text to paste into Atlassian's listing form when the listing is submitted. `npm test` checks every field against its limit (`test/listing.test.ts`). His public details, given on 4-dec: the publisher name (Alessandro Lair), the support email, and the README and privacy policy in the public repository.

We list a **copy** of the app (`scripts/marketplace-copy.mjs`), never the app the judges install: "Once you've listed an app on the Marketplace, you won't be able to distribute the app via the developer console".

## App details

### App name (max 60)
```text
Payment Gate for Jira
```

### Tagline (max 130)
```text
Hold a supplier when its bank details change, verify by call-back, and block payment runs that would pay the wrong account
```
Marketplace refuses a tagline that ends with a sign, so it has no final period (16-dec).

### Summary (max 250)
```text
Three defenses against fake bank-detail changes: a call-back to the phone on file, a payment file signed after two approvals, and the bank's export checked after payment. People, Rovo and AI agents ask the same gate.
```

## Highlights (exactly 3)

Screenshots: 1840 × 900 px, `marketplace/art/highlight1.png` to `highlight3.png` (the dev site on 16-dec, with Jira's sidebar cropped out and the development build's "DEV" badge painted out, as installed builds do not show it). The form no longer asks for the 580 × 330 crops.

### Highlight 1 title (max 50)
```text
Hold the supplier until the change is verified
```

### Highlight 1 text (max 220)
```text
A bank-detail change becomes a Jira issue. The gate lists the warning signs, each citing its rule in your payment policy, and keeps the supplier on hold until the call-back and approvals are done.
```

### Highlight 1 caption (max 220)
```text
The issue panel on a bank-detail change: why the supplier is on hold, the verification steps still missing and who can do each one.
```

### Highlight 2 title (max 50)
```text
Check, then sign off the payment file
```

### Highlight 2 text (max 220)
```text
Check a CSV or SEPA pain.001 file before it goes to the bank: every line gets PAY, HOLD or BLOCK. Two different people approve the clean file and the app signs it; Verify before upload refuses a copy changed later.
```

### Highlight 2 caption (max 220)
```text
A SEPA payment file checked line by line: lines to suppliers on hold wait, a line to an account no supplier has is blocked, and the bank gets a file with only the line that can be paid.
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
Asked "Can we pay supplier V-LUMA now?", the Payment Gate agent in Rovo answers HOLD, with the warning signs and the steps still missing; the issue notes that an agent asked, and for whom.
```

## More details

### More details (max 1000)
```text
Payment Gate is a payment control for accounts payable in Jira. A fraudster posing as a supplier asks for a new bank account before a big invoice is due. The bank's name check cannot tell if the supplier asked.

- A bank-detail change becomes a Jira issue, from the app's form or an ordinary ticket.
- Warning signs: look-alike domains, Verification of Payee, a big payment due soon, pressure words, a new phone, another supplier's account.
- The supplier stays on hold until separate people call back the number on file and approve; each step is a comment.
- Payment files (CSV or SEPA pain.001) are checked line by line, signed after two approvals, and checked again before upload.
- "Look back" finds new accounts nobody logged first (in the newest 100 tickets of 90 days).
- Admins set the AI agents' daily limit and see an audit trail.

Rules decide; language models only explain. It runs on Atlassian and sends no data outside it. "Try it in 60 seconds" shows it with invented suppliers.
```

### Release summary (max 80)
```text
First release: supplier holds, payment-run checks, a Rovo agent and MCP tools.
```

### Release notes (max 1000)
```text
Payment Gate for Jira Cloud. Holds a supplier while a bank-detail change is verified, with a call-back to the phone on file and separation of duties checked on the server; each step is a comment on the issue, and the panel shows the strongest warning signs first. Spots an account not on file for its supplier in an ordinary ticket and offers to log the change. Checks CSV and SEPA pain.001 payment files and payment runs line by line; a workflow validator blocks a run that is not payable. Once two people approve a payment file, the app signs it, and "Verify just before upload" refuses a copy changed since. "Look back: the last 90 days" reads the newest 100 tickets, as you, and lists those that gave a known supplier a new account, flagging any nobody logged. "Check this site" says whether Rovo, Confluence and Teamwork Graph are there. Includes the Payment Gate agent for Rovo and the can-pay, explain-hold and list-held-suppliers tools for MCP clients, off until a site admin turns them on.
```

## Support and legal

| Field | Value |
|---|---|
| Support contact | the email of the partner profile on Marketplace (set there on 16-dec; not repeated here) |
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
- **Where the app keeps data:** only in Atlassian. The app writes Jira issues, issue properties and comments, Forge storage (key-value store) and, only if someone sets up the demo, one Confluence page. It has no back end of its own and no egress: it sends no data outside Atlassian (Runs on Atlassian).
- **Personal data it processes:** the Atlassian account IDs of the people who record each verification step, with the time; supplier contact details on file (email domains, phone numbers); bank accounts, which can be personal data when the supplier is a sole trader. The issue properties and comments that the app writes carry masked bank accounts only; the full account stays in Forge storage. The app reads the summary and description of each new issue, and of an issue whose Payment gate panel someone opens, to spot an account that differs from the one on file, and keeps nothing else from them. When a bank-detail change is open, the issue panel shows the person looking who else works with that supplier and the related issues and pages (from a Jira search and Atlassian's Teamwork Graph, read as that person, with only the supplier's name and Atlassian IDs sent), and keeps nothing from it.
- **Third parties and sub-processors:** none. Rovo is an Atlassian service. MCP clients are chosen by the customer, and the app's MCP tools stay off until a site admin turns them on.
- **Who at the vendor can read customer data:** nobody. The app has no way to read a customer's storage. The app logs hold short technical lines (an issue key, the gate's result, or a short error that can include a supplier name), shown to the developer under Atlassian's rules for app logs.
- **Retention:** until the customer deletes the data or uninstalls the app. After an uninstall, Atlassian deletes the app's storage under its Forge rules (🔬 check the period before submitting).
- **Data residency:** 🔬 check what Atlassian says for an app that only uses Forge storage, before answering.
- **Authentication and authorization:** handled by Forge. The admin-only actions (supplier import, setting up the demo) are checked on the server as the person who pressed the button.
- **AI:** the app itself calls no language model. Rules decide; the Rovo agent (Atlassian's Rovo) only explains the gate's answer.
- **Security contact:** the email of the partner profile on Marketplace.

### Why each scope
| Scope | Why the app needs it |
|---|---|
| `read:jira-work` | Read the bank-detail change requests and payment runs it checks, with the issue properties that link them to the gate; read the summary and description of new issues, and of an issue whose panel is opened, to spot an account not on file; find a project for the demo; search, as the person looking, for issues that name a supplier whose bank-detail change is open (by its name only), to show related work in the panel. |
| `write:jira-work` | Create issues: a reported bank-detail change, a payment run made from a checked file, the demo issues. Write the gate's issue properties and comments (internal in Jira Service Management), with masked accounts only, and move an issue the app created to a done status once its change is verified or rejected. |
| `storage:app` | Keep the supplier records, the verified and pending bank accounts, the verification steps, the payment runs, the approvals of payment files and the daily limit of each agent. |
| `report:personal-data` | Once a week, report to Atlassian the Atlassian account IDs the app keeps (who logged a change or a run, recorded a step, approved a file or changed an agent's limit, and the agents' own accounts), and erase those of closed accounts. |
| `read:space:confluence` | Find a space for the payment policy page. |
| `read:page:confluence` | Read the policy page, so each warning sign links to its section. |
| `write:page:confluence` | Write the payment policy page when an admin sets up the demo. |
| `read:graph:user:atlassian` | Teamwork Graph, read-only and as the person looking: the people (account IDs) behind the comments and pages below, suggested in the issue panel as colleagues who work with a supplier whose bank-detail change is open. |
| `read:graph:issue:jira` | Teamwork Graph: the Jira issues that name that supplier, found first with a Jira search. |
| `read:graph:issue-comment:jira` | Teamwork Graph: who commented on those issues in the last 90 days. |
| `read:graph:page:confluence` | Teamwork Graph: the person's own recent Confluence pages that name the supplier, and who contributed to them. |
