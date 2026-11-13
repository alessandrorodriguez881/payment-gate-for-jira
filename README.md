# Payment Gate for Jira (working name) · Codegeist 2026

**No supplier payment leaves without passing the gate, whether a person or an AI agent prepares it.**
When a supplier's bank details change and something does not add up, payments to that supplier are held until the right, separate people have verified the change.

Status (13-nov-2026): the rules engine and its tests are done and run locally. The Forge app (manifest, Rovo agent, `rovo:mcp` tools, workflow validator) is a **draft** that has not been deployed yet.

## What it does
- **Bank-detail change requests (Jira Service Management):** checks the request for look-alike and off-channel sender domains, IBAN checksum and country, Verification of Payee result, big payments due soon, pressure language, new phone numbers and recent contact changes. Each signal cites its policy rule.
- **Hold and verify:** every change needs a call-back to the phone number on file. Elevated changes also need two approvals and a confirmation from a colleague who works with the supplier. The requester, the person who calls back and the approvers must all be different people.
- **One gate for every payer:** `can-pay` answers PAY, HOLD, BLOCK or ESCALATE. The same answer serves the Rovo agent, external AI agents through the Atlassian MCP server (`rovo:mcp`) and a Jira workflow validator that stops a payment run from being released. AI agents also have a spending mandate: above it, a person must release the payment.

## Run the tests
Node.js 24 or later, no dependencies:
```
npm test
```
- `test/core.test.ts`: the rules, with planted cases.
- `test/handlers.test.ts`: the demo story end to end, with an in-memory store.
- `test/bench.test.ts`: a noise bench of 640 seeded cases, with thresholds written before the first run. Results and limits are in [BENCH.md](BENCH.md).

## Honest limits
- All suppliers, people, phone numbers and accounts are invented demo data.
- The bench uses synthetic data made by us, so it measures the rules against our own assumptions.
- When the supplier's real mailbox is hacked, the sender is genuine. In that case the call-back is what stops the fraud.

## How it was built
Built by Alessandro Lair with Claude Code (Anthropic) as a coding assistant: the idea, the decisions and the checks are his. The rules decide, and the Rovo agent only explains. The app does not call Forge LLMs.
