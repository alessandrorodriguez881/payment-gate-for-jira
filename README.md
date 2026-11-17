# Payment Gate for Jira (working name) · Codegeist 2026

**No supplier payment leaves without passing the gate, whether a person or an AI agent prepares it.**
When a supplier's bank details change and something does not add up, payments to that supplier are held until the right, separate people have verified the change.

**Why in Jira, not in the ERP:** the change request already arrives as a ticket, the people who must verify it (accounts payable, treasury, the colleague who knows the supplier, the approvers) already work there, and the evidence (who called back, on which number, who approved) belongs to that ticket. The ERP keeps paying; the gate decides whether it may.

**Demo video (<DURACION_DEL_VIDEO>):** <URL_DEL_VIDEO>

**Install it on your Jira Cloud site:** <ENLACE_DE_INSTALACION> (Forge installation link)

[![tests](https://github.com/<USUARIO_DE_GITHUB>/<NOMBRE_DEL_REPO>/actions/workflows/tests.yml/badge.svg)](https://github.com/<USUARIO_DE_GITHUB>/<NOMBRE_DEL_REPO>/actions/workflows/tests.yml)

## For judges: 60 seconds

<RUTA_DE_60_SEGUNDOS: se escribe tras el primer despliegue en el sitio de desarrollo, con el nombre exacto de cada botón y lo que se ve; recorrida en un sitio limpio>

| Step | What you should see |
|---|---|
| **<BOTON_O_PASO>** | <LO_QUE_SE_VE> |

### Run the tests (no keys, no network, no install)
Node.js 24 or later (`npm install` only adds the Forge SDK; the rules and their tests use none of it):
```
npm test
npm run bench
```
`npm test` runs 39 tests:
- `test/core.test.ts`: the rules, with planted cases;
- `test/handlers.test.ts`: the demo story end to end, with an in-memory store;
- `test/panel.test.ts`: what the issue panel shows each person. It only offers the steps the gate would accept from that person;
- `test/bench.test.ts`: a noise bench of 640 seeded cases, with thresholds written before the first run;
- `test/site.test.ts`: "Set up demo", the trigger, the issue panel and the demo personas against a fake Jira. A step is recorded only if the panel offered it to that person;
- `test/import.test.ts`: the supplier import from an ERP CSV. A re-import can never swap a supplier's bank account, call-back phone or email domains.

`npm run bench` prints the bench table for three seeds. GitHub Actions runs the tests on every push (the badge at the top).

### What it does
- **Bank-detail change requests (Jira Service Management):** the app checks each request for:
  - look-alike and off-channel sender domains;
  - the IBAN checksum and its country;
  - the Verification of Payee result;
  - big payments due soon;
  - pressure language, a new phone number and recent contact changes.

  Each signal cites its policy rule.
- **Hold and verify:** every change needs a call-back to the phone number on file. Elevated changes also need two approvals and a confirmation from a colleague who works with the supplier. The requester, the person who calls back and the approvers must all be different people.
- **One gate for every payer:** `can-pay` answers PAY, HOLD, BLOCK or ESCALATE. The same answer serves:
  - the Rovo agent;
  - external AI agents, through the Atlassian MCP server (`rovo:mcp`);
  - a Jira workflow validator that stops a payment run from being released.

  AI agents also have a spending mandate: above it, a person must release the payment.
- **Supplier import from your ERP (CSV):** new suppliers come in from the file; for an existing supplier only the name can change. A different bank account, phone or domain in the file is reported, never applied: it needs a verified bank-detail change.

### Where each number comes from
| Number | Where it comes from | Check it yourself |
|---|---|---|
| 39 tests | `test/*.test.ts` | `npm test` |
| 640 bench cases (200 invented suppliers, 400 legit changes, 4 fraud types × 60) | `src/bench/generate.ts` | `npm run bench` |
| 97-100 % of look-alike and free-mail frauds get the extra steps (T1, T2, T4, three seeds) | [BENCH.md](BENCH.md) | `npm run bench` |
| 1.8-4.5 % of legit changes get the extra steps | [BENCH.md](BENCH.md) | `npm run bench` |
| 53-62 % when the supplier's real mailbox is hacked (T3) | [BENCH.md](BENCH.md) | `npm run bench` |

### What is real and what is simulated
- **Real:** the rules, the separation of duties, the IBAN checksum and the look-alike detection run as written and are tested.
- **Simulated or synthetic:** every supplier, person, phone number, bank account and payment is invented demo data. The Verification of Payee result is an input field: the app does not call a bank.
- **Deployed on a Jira test site (17-nov):** the Forge app is registered, deployed to the development environment and installed on a developer site. "Set up demo" creates the 3 bank-detail change requests and the payment run as Jira issues; the trigger puts those 3 suppliers on hold; the `can-pay` action answers PAY (12,900), ESCALATE (30,000, above the agent's mandate) and HOLD (48,250 to Acme's new account), as in the tests. The issue panel and the page work in Jira, and the workflow validator on the "Done" transition stops the payment run while any line is on hold. Not checked yet: the MCP connection from Claude. The Teamwork Graph lookup is still to do.

### Honest limits
- **The bench uses synthetic data made by us,** so it measures the rules against our own assumptions about fraud and noise. It does not use real accounts-payable data.
- **One rule was changed after the first bench run.** A request from a domain that is not on file was a medium signal, and free-mail frauds passed as standard 31 times out of 60. It is now a high signal, with the thresholds unchanged, and it was confirmed on two new seeds ([BENCH.md](BENCH.md)).
- **The weak spot is a hacked real mailbox:** the sender is genuine, so only the account, the VoP result and the timing can raise the bar. The mandatory call-back to the number on file is what stops it.
- **The extra friction is not counted:** in the bench, legit requests always come from a domain on file. A supplier writing from a new domain after a rebrand would get the extra steps.

### Use of AI
- **In the product:** rules make every decision. The Rovo agent only explains the decisions and cites the policy, and it never decides a payment. The app does not call Forge LLMs.
- **In development:** built by Alessandro Lair with Claude Code (Anthropic) as a coding assistant. The idea, the decisions and the checks are his.
