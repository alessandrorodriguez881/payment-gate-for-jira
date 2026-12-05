# Payment Gate for Jira · Codegeist 2026

### Changed bank details? The payment file waits

**When a supplier's bank details change, the gate reads the warning signs, holds that supplier until the right, separate people have verified the change, and checks every line of the payment file before it goes to the bank.**
People, the Rovo agent and outside AI agents ask the same gate before they pay: PAY, HOLD, BLOCK or ESCALATE. In Jira, the app's workflow validator (one optional step below) stops the payment run while any line is not payable.

**Why it matters:** a public consortium in Spain asked for a bank certificate before changing a supplier's account. The certificate was forged, and about €400,000 went to the fraudster over four months ([news, 2020](https://www.diarimes.com/es/camp-tarragona/200602/estafan-400-000-euros-copate-con-cambio-fraudulento-del-numero-cuenta-corriente-un-proveedor_79544.html)). In 2026 the Guardia Civil found the same move, with forged account certificates, at five companies at once ([news, 2026](https://www.eldebate.com/espana/la-voz-de-cordoba/actualidad/20260428/guardia-civil-destapa-cinco-estafas-empresas-entre-ellas-cordoba-correos-suplantaban-proveedores_411879.html)). Spain's police give one piece of advice: confirm any change of bank details through a second channel before paying ([Policía Nacional, 2026](https://esradioalbacete.es/la-policia-nacional-logra-bloquear-74-800-euros-procedentes-de-dos-estafas-cometidas-mediante-la-suplantacion-de-correo-electronico-empresarial-bec/)). The gate makes that call-back mandatory. The banks' new name check does not close the gap: since October 2025, euro-area banks tell the payer whether the name matches the IBAN (Verification of Payee), but a bank that ran the check is not liable if the payer pays anyway, and a business can opt out of it for payment files sent as a batch ([Regulation (EU) 2024/886, Art. 5c](https://eur-lex.europa.eu/eli/reg/2024/886/oj)).

**Why in Jira, not in the ERP:** the change request already arrives as a ticket, the people who must verify it (accounts payable, treasury, the colleague who knows the supplier, the approvers) already work there, and the evidence (who called back, on which number, who approved) belongs to that ticket. The ERP keeps paying; the gate tells every payer that asks whether it may, and stops the payment-run issue in Jira.

![One gate, four payers: a person in Jira, the Rovo agent, outside AI agents over MCP and the Jira workflow ask the same gate](media/diagram.png)

**Demo video (<DURACION_DEL_VIDEO>):** <URL_DEL_VIDEO>

**Install it on your Jira Cloud site:** <ENLACE_DE_INSTALACION> (Forge installation link)

**Privacy:** the app runs only on Atlassian's Forge platform and sends no data outside Atlassian ([privacy policy](PRIVACY.md)).

[![tests](https://github.com/alessandrorodriguez881/payment-gate-for-jira/actions/workflows/tests.yml/badge.svg)](https://github.com/alessandrorodriguez881/payment-gate-for-jira/actions/workflows/tests.yml)

## For judges: 60 seconds

You need a Jira Cloud site where you are a Jira admin, with a **company-managed** space (project). If there is none, create one and pick **Company-managed** when Jira asks for the type, for example "Supplier payments" with the key PAY: the app's workflow validator (optional step below) fits only company-managed workflows. Confluence on the same site is optional: with it, "Set up demo" also writes the policy page.

| # | Do this | What you should see |
|---|---|---|
| 1 | Install the app with the link above. | Jira asks you to allow the app's permissions. |
| 2 | Left sidebar: **Apps → Payment gate**. Tab **Demo** → **Set up demo**. | "Demo ready in project PAY" (or your project's key): 3 bank-detail change requests and 1 payment run, created as Jira issues. With Confluence, a link to the policy page "AP-POL-07 Supplier bank detail changes". |
| 3 | Tab **On hold**. | Acme Supplies, Nordlicht Logistik and Orbis Facility Services, each with its request issue and its risk. |
| 4 | Open Acme's request (the first issue). In the issue sidebar, open **Payment gate** (or click the apps button under the issue title and pick **Payment gate**). | "Acme Supplies S.L. (demo) is ON HOLD". Below, the warning signs (a look-alike sender domain, an account in another country, a Verification of Payee mismatch, a big payment due soon, pressure words, a new phone number), each linked to its policy section, and the steps still missing. Pick a role in the **Demo personas** box to record a step: the panel only offers what that person may do. |
| 5 | In the same panel: **Ask the Payment Gate agent in Rovo** (shown when Rovo is on for the site; on our brand-new test site Rovo did not show up, so if the button is missing, go on to step 6). | Rovo opens with the app's agent. It asks the gate and answers HOLD, with the reasons and the missing steps. |
| 6 | Back on the page: tab **Check a payment file** → **Load a sample SEPA file** → **Check the file**. | "Do not send this file as it is: 2 on hold, 1 blocked". The table shows 2 PAY, 2 HOLD and 1 BLOCK (an account no supplier has). Below it, the file for the bank: the same SEPA file with only the 2 PAY payments and its count updated. |
| 7 | Below the file: **Approve the file for the bank (1 of 2)**. Then tab **Sign for the bank**: in **Approve as**, pick **CFO (second approver)** → **Approve and sign (2 of 2)** → **Try it: put the fraudster's account in line 1**. | "Approved (1 of 2)"; then the file is **Signed**, with its signature and the site's key. With your own account as the second approver, the app refuses: the same person cannot approve twice. The changed copy gets "This is not the signed file: do not upload it": line 1's account is not the approved one (LT… instead of IE…), and the gate puts it on HOLD. |
| 8 | **Create the payment run in Jira**, open the new issue and move it to **Done**. | With the validator added (below), Jira refuses and names each supplier that is not payable. |
| 9 | Tab **Report a bank-detail change**. Supplier **Luma Print S.r.l. (demo)**; new IBAN `GB82 WEST 1234 5698 7654 32`; sent from `accounts@lumaprint-billing.example`; text `Urgent: after an audit our bank account changed. Please pay the open invoice to the new account today.`; phone `+44 7700 900123`; Verification of Payee **No match**. Then **Log the request and hold the supplier**. | "Luma Print S.r.l. (demo) is ON HOLD (elevated)", a new Jira issue, 5 warning signs and 3 missing steps. You sent it, so the panel will not let your own account call back or approve it. |

**Optional, 1 minute: your own supplier, not the demo's.** Tab **Import suppliers** → **Load an example** (Kite Freight, an invented Dutch supplier; you can edit it, but keep its name and IBAN different from the other suppliers') → **Import suppliers**. Then put its IBAN in a payment file: it gets PAY. Or report a bank-detail change for it: it goes on hold at once, like any real supplier, and other people must verify it. With one account it stays on hold, because the Demo personas only act on the five demo suppliers.

**Optional, 2 minutes: let Jira stop the payment run.** Project settings → **Workflows** → **Edit workflow** → click the transition into **Done** → **Validate details** → **+** → **Payment gate check** → **Update workflow**.

**Optional, 3 minutes: your own AI agent, through MCP.** As a site admin, in admin.atlassian.com: **Apps** → **Sites** → your site → **Connected apps** → **Payment Gate** → **View app details** → **Tools** → **Enable tools**. Then connect an MCP client, for example Claude Code:
```
claude mcp add --transport http payment-gate https://mcp.atlassian.com/forge/014aa882-9d16-4345-bb75-71b974d27767
```
Sign in when it asks, then ask it to pay Bluewave Cloud Ltd (`V-BLUE`, verified account `IE59DEMO99990300000003`): 12,900 EUR comes back PAY, and 30,000 EUR comes back ESCALATE (above the agent's daily mandate of 25,000). Asked to pay Acme's new account, it gets HOLD.

On 28-nov the route was walked on a brand-new Jira site, as a judge would: steps 1 to 4, 6, 8 and 9 and the validator path gave what this table says. Step 7, the signed file, was added on 4-dec: it is in the code and the tests, and it reaches the judges' app with the next deployment. Step 5 was tried on the developer's test site; on the brand-new site Rovo had no agents yet, so the button stayed hidden, as designed, and on 2-dec it still did not show there. The MCP answers were tried on the developer's test site.

### Run the tests (no keys, no network, no install)
Node.js 24 or later (`npm install` only adds the Forge SDK; the rules and their tests use none of it):
```
npm test
npm run bench
```
`npm test` runs 134 tests:
- `test/core.test.ts`: the rules, with planted cases;
- `test/handlers.test.ts`: the demo story end to end, with an in-memory store;
- `test/panel.test.ts`: what the issue panel shows each person. It only offers the steps the gate would accept from that person;
- `test/bench.test.ts`: a noise bench of 640 seeded cases, with thresholds written before the first run;
- `test/site.test.ts`: "Set up demo", the trigger, the issue panel and the demo personas against a fake Jira. A step is recorded only if the panel offered it to that person;
- `test/import.test.ts`: the supplier import from an ERP CSV. A re-import can never swap a supplier's bank account, call-back phone or email domains. The import tab's example creates a supplier the gate checks like any real one;
- `test/import-example.test.ts`: that example (Kite Freight) in detail: valid test data, a second import changes nothing, found by name, PAY in a payment file without changing the sample files' answers, and a change for it stays on hold, because the Demo personas only act on the demo's own suppliers;
- `test/inputs.test.ts`: the "Report a bank-detail change" form (the person who sends it is the requester, even though the app creates the issue) and the payment file (CSV or SEPA pain.001) checked line by line and turned into a payment run;
- `test/fresh-eyes.test.ts`: the ways a fresh-eyes review (21-nov) found to fool the gate, each now refused: a decoy account hidden in a SEPA file, an import that would make a held or rejected fraud account payable, an elevated change on an imported supplier that could never be finished, and buttons on a second request that would always fail.
- `test/skill.test.ts`: the answers quoted in the skill for other AI agents are the gate's own words, so the skill never teaches an answer the gate does not give;
- `test/policy-page.test.ts`: the Confluence policy page has a section for every rule the gate can cite, with the same numbers as the code; a page the app lost track of is found again, not duplicated; without Confluence the gate shows the rule numbers without links;
- `test/judge-manifest.test.ts`: the build that judges install has no development-only web trigger, and every other line stays as it was;
- `test/marketplace-copy.test.ts`: the copy for the Marketplace listing gets its own app id and the same build, so the judges' installation link keeps working;
- `test/listing.test.ts`: the Marketplace listing texts fit Atlassian's limits;
- `test/invoice.test.ts`: can-pay by invoice: the same invoice asked again is counted once, the same number with other details is ESCALATE, a mandate lowered since the first answer still applies, and without a number every PAY counts;
- `test/prompt-injection.test.ts`: a fraud email can fool an AI agent, not the gate. Orders hidden in the email tick no verification step; fields a fooled agent adds (override, approvedBy, decision) never reach `can-pay`; orders written inside its four fields never give PAY; and the Forge entry point reads the call exactly as the tests do;
- `test/clean-file.test.ts`: the file for the bank: only the PAY lines; a CSV keeps its header, separator, quotes and line breaks; a SEPA file keeps its structure, with the counts and control sums of every block recomputed, a block left empty removed and a decoy in a comment ignored. Checked again, every line of the clean file is PAY.
- `test/release.test.ts`: the signed file for the bank. The person who approved cannot sign too, and demo personas only act on demo files. At the second approval the gate checks every line again: a supplier put on hold in between stops the file. The Ed25519 signature checks with the public key. "Verify before upload" accepts the signed file saved with other line endings, and names the line whose account or amount changed, a missing payment and a change outside the payments. The same signed file twice is one release, and the page never gets the private key. The offline checker `scripts/verify-bank-file.mjs` passes the signed file and fails a changed copy, a changed statement and a statement signed with another key, also from the command line.

`npm run bench` prints the bench table for three seeds. GitHub Actions runs the tests on every push (the badge at the top).

### What it does
- **Bank-detail change requests (one Jira issue each):** the app checks each request for:
  - look-alike and off-channel sender domains;
  - the IBAN checksum and its country;
  - the Verification of Payee result;
  - big payments due soon;
  - pressure language, a new phone number and recent contact changes.

  Each signal cites its policy rule, linked to that section of the policy page in Confluence.
- **Hold and verify:** every change needs a call-back to the phone number on file. Elevated changes also need two approvals and a confirmation from a colleague who works with the supplier. Separation of duties: the requester cannot call back, confirm or approve; the person who calls back cannot confirm or approve; two approvals need two different people. A second change for the same supplier while one is open is logged and not applied.
- **One gate for every payer:** `can-pay` answers PAY, HOLD, BLOCK or ESCALATE. The same answer serves:
  - the Rovo agent, which the issue panel opens with one button ("Ask the Payment Gate agent in Rovo");
  - external AI agents, through the Atlassian MCP server (`rovo:mcp`);
  - a Jira workflow validator that stops a payment run from being released.

  AI agents also have a daily spending mandate (25,000 in the demo). A payment that would take the agent's day above it comes back ESCALATE, so a person must release it; splitting a payment does not get round it. The total is counted per Jira account the agent signs in with. With an invoice number, asking again about the same invoice does not count it twice (the same number with another amount, account or supplier comes back ESCALATE); without one, every PAY counts.
- **Report a bank-detail change (a form on the app's page):** pick the supplier, type the new IBAN, the sender's email and the text of the request. The app creates the Jira issue and puts the supplier on hold at once, with the signals and the steps still missing. The person who sent the form is the requester, so they cannot also call back or approve (on the invented demo suppliers, the demo personas let one account play every role to show the whole flow).
- **Check a payment file before it goes to the bank:** paste or choose the file your ERP would send (CSV, or the SEPA credit transfer file `pain.001`). Every line gets PAY, HOLD or BLOCK; lines without a supplier id are matched by their IBAN, and an account that no supplier has is blocked. When some line must wait, the app gives the file for the bank: the same file with only the PAY lines (a SEPA file with its counts and control sums updated), so what is safe goes today and the rest waits. One click turns the checked file into a payment-run issue, which the workflow validator stops at "Done" while any line is not PAY. Two sample files are one click away.
- **Signed by two people before it goes to the bank (four eyes):** on its way from Jira to the bank portal, a file can still be changed: malware on a PC, an insider, a wrong copy. One person approves the file for the bank. A second, different person approves it in **Sign for the bank**: the gate checks every line again, because a supplier may have gone on hold in between, and only then the app signs the file with its own Ed25519 key. It is the four-eyes release that bank portals ask for, done before the file leaves Jira. The private key stays in Forge's secret storage; the page shows only the public key. Just before the upload, **Verify before upload** says whether a file is exactly the signed one and, if not, which line changed and what the gate says about it. The same signed file approved again is caught: sending it twice would pay twice. An auditor can check the file without the app, Jira or a network: `node scripts/verify-bank-file.mjs payments.xml signature.txt --fingerprint "<the key the app shows>"`.
- **Supplier import from your ERP (CSV):** new suppliers come in from the file; for an existing supplier only the name can change. A different bank account, phone or domain in the file is reported, never applied: it needs a verified bank-detail change.
- **The policy as a Confluence page:** "Set up demo" writes the policy (AP-POL-07) to a Confluence page, one section per rule the gate cites, with the same numbers the code uses. Every warning sign in the issue panel, every line of a payment file or run, the validator's message and the answers to AI agents (`policyUrl`) link to their section. The page says at the top that editing it does not change the gate. If the site has no Confluence, or the app cannot write there, the gate works the same and shows the rule numbers without links.
- **A skill for other AI agents:** [`skills/payment-gate/SKILL.md`](skills/payment-gate/SKILL.md) tells any agent (Claude, Cursor and others) how to connect to the gate through the Atlassian MCP server, to ask before every supplier payment and what to do with each answer.

### Where each number comes from
| Number | Where it comes from | Check it yourself |
|---|---|---|
| 134 tests | `test/*.test.ts` | `npm test` |
| 640 bench cases (200 invented suppliers, 400 legit changes, 4 fraud types × 60) | `src/bench/generate.ts` | `npm run bench` |
| 97-100 % of look-alike and free-mail frauds get the extra steps (T1, T2, T4, three seeds) | [BENCH.md](BENCH.md) | `npm run bench` |
| 1.8-4.5 % of legit changes get the extra steps | [BENCH.md](BENCH.md) | `npm run bench` |
| 53-62 % when the supplier's real mailbox is hacked (T3) | [BENCH.md](BENCH.md) | `npm run bench` |

### What is real and what is simulated
- **Real:** the rules, the separation of duties, the IBAN checksum, the look-alike detection and the Ed25519 signature of the file for the bank run as written and are tested.
- **Simulated or synthetic:** every supplier, person, phone number, bank account and payment is invented demo data. The Verification of Payee result is an input field: the app does not call a bank.
- **Deployed on a Jira test site (17-nov):** the Forge app is registered, deployed to the development environment and installed on a developer site. "Set up demo" creates the 3 bank-detail change requests and the payment run as Jira issues; the trigger puts those 3 suppliers on hold; the `can-pay` action answers PAY (12,900), ESCALATE (30,000, above the agent's mandate) and HOLD (48,250 to Acme's new account), as in the tests. The issue panel and the page work in Jira, and the workflow validator on the "Done" transition stops the payment run while any line is on hold. Claude, connected through the Atlassian MCP server, got the same three answers (17-nov). Since 19-nov the gate also shows by itself in the issue sidebar, only on the issues it knows. On 20-nov the form and the payment-file check were tried on the same site: the sample SEPA file came back 2 PAY, 2 HOLD and 1 BLOCK and became a payment-run issue, and a request logged with the form put its supplier on hold with the person who sent it as the requester. On 23-nov the app was also connected to Confluence on the same site: it wrote the policy page in the Legal space (the site has no finance space), and the links in the issue panel and in the payment-file table open the right section of it. On 23-nov, after S1 and S2, the issues on the same site were read through the REST API: each showed only a reference and the masked account. Moving the demo payment run to Done was still blocked, now by the lines the app kept, and "Set up demo" ran after the app asked Jira, as the person who pressed it, whether they are a Jira admin. On 24-nov the Rovo agent was tried in its chat on the same site: asked "Can we pay Acme Supplies today?", it first made up a supplier ID, an account and an amount and got a wrong BLOCK; after the fix below it passed only "Acme Supplies" and answered HOLD with the signs and the missing steps, and the panel's button opens it on the issue.
- **Not built:** the Teamwork Graph lookup. Today the colleagues who work with each supplier are a stored list, filled only for the demo suppliers; for an imported supplier, anyone other than the requester and the person who called back can give that confirmation. The rules live in the app's code; the Confluence page is their readable copy, and editing it does not change them.

### Honest limits
- **The bench uses synthetic data made by us,** so it measures the rules against our own assumptions about fraud and noise. It does not use real accounts-payable data.
- **One rule was changed after the first bench run.** A request from a domain that is not on file was a medium signal, and free-mail frauds passed as standard 31 times out of 60. It is now a high signal, with the thresholds unchanged, and it was confirmed on two new seeds ([BENCH.md](BENCH.md)).
- **The weak spot is a hacked real mailbox:** the sender is genuine, so only the account, the VoP result and the timing can raise the bar. The mandatory call-back to the number on file is what stops it.
- **The gate does not connect to an ERP or a bank.** It answers whoever asks (people, the Rovo agent, external AI agents through MCP), checks the payment file you give it and blocks the payment-run issue in Jira. A payment or a file sent to the bank without asking is not stopped.
- **The signature shows where a file came from; the bank does not check it:** the bank does not know the app's key. The person who uploads the file, or an auditor, checks it in "Verify before upload" or offline with `scripts/verify-bank-file.mjs`. Anyone can make a key, so that check compares the key with the one the app shows. A file uploaded without that check is not stopped.
- **The SEPA file is read, not validated:** from each transaction the app reads only the creditor name, the creditor IBAN and the amount, skipping comments, processing instructions and CDATA as an XML parser would. It does not check the file against the XML schema. A transaction with two accounts or two amounts, and amounts that could be read two ways ("1.250"), are refused rather than guessed.
- **Full accounts stay out of Jira, except for a moment:** since 23-nov a request and a run's lines live in the app's storage, and the Jira issue keeps only a reference and the masked account. The workflow validator checks the lines the app stored, so editing or deleting the issue's data through the REST API changes nothing, and a reference copied onto another issue (a clone) is refused there. An integration can still create an issue with the full data: the trigger moves it to the app and masks the issue within seconds, and until then it can be read. Payment runs made before 23-nov are not released until they are made again from the file.
- **Confluence is optional and asks for three more permissions:** reading spaces, reading pages and writing pages. The app must also be installed in Confluence on the same site; it writes only its own policy page.
- **Admin-only actions are checked as the person:** importing suppliers and "Set up demo" (which also resets the agents' daily totals) run only for a Jira admin; anyone else is told to ask one. The app checks it on the server, as the person who pressed the button, because Jira does not let a Forge app ask about someone else. If Forge has not yet been allowed to act for that person, it asks them once to "Allow access" (on the developer's site it did not ask). Only the admin path was tried on the site, with one account; the refusal is covered by the tests.
- **The Rovo agent is a language model:** on 24-nov, before a fix, it made up a supplier ID, an account and an amount when the person gave none. Now the actions take the supplier by ID or by name (whole words only: a fragment such as "ltd" matches nobody, and several matches are never guessed between), the account and the amount only when the person gave them, and the gate never clears a payment without a named account (it answers HOLD for a supplier on hold, BLOCK otherwise). Its words can still be wrong; the decision is always the gate's.
- **No currency conversion:** amounts are compared as plain numbers, so the agent's mandate assumes one currency (EUR in the demo).
- **The extra friction is not counted:** in the bench, legit requests always come from a domain on file. A supplier writing from a new domain after a rebrand would get the extra steps.

### Use of AI
- **In the product:** rules make every decision. The Rovo agent only explains the decisions and cites the policy rule number (for example AP-POL-07 §2.1), and it never decides a payment. The app does not call Forge LLMs.
- **In development:** built by Alessandro Lair with Claude Code (Anthropic). Claude Code wrote most of the code, the tests and the texts; Alessandro chose the problem and the idea, and made the main decisions: the scope, the name and what goes public.
