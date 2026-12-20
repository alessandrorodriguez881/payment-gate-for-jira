# Payment Gate: privacy policy

Last updated: 20 December 2026

Payment Gate is a Forge app for Jira, published by Alessandro Lair ("we"). It puts a supplier's payments on hold while a change of bank details is verified, and it blocks a payment run in Jira when one of its lines is not payable.

## In short

- The app runs only on Atlassian's Forge platform ("Runs on Atlassian"). It sends no data to any server outside Atlassian. If a site admin connects an outside AI agent over Atlassian's MCP server, that agent receives the gate's answers (the decision, its reasons and masked bank accounts) through Atlassian's server. It uses no cookies, no analytics and no tracking.
- What the app stores stays in your site's app storage, which Atlassian hosts. We, the developer, cannot read it.
- We do not sell or share data with anyone.

## What the app reads and stores

On your Atlassian site, the app:

- **reads and writes Jira issues.** It creates issues when someone reports a bank-detail change in the app, turns a checked payment file into a payment run, or sets up the demo ("Try it in 60 seconds" or "Reset the demo"). The demo also makes three ordinary issues that name two invented suppliers, assigned to the person who pressed the button, and "Try it in 60 seconds" makes one invented email ticket. On the issues it tracks, it adds comments (why the supplier is on hold, each verification step with the person who recorded it, and the result) and, when a change is verified or rejected, moves an issue it created to a done status if the workflow allows it. In Jira Service Management these comments are internal: the customer who wrote the ticket does not see them. The data it keeps on an issue (issue properties) and its comments carry masked bank accounts only: when a full account number arrives in an issue property, the app moves it to its storage and leaves the masked one.
- **reads the summary and description of each new Jira issue, and of an issue when someone opens its Payment gate panel**, only to look for a bank account that differs from the one on file for one of your suppliers. If it finds one, it adds a comment to that issue, with the account masked, and a marker that shows the app's panel there. When a new issue's summary starts with the name of a bank's export of payments sent ("Bank export", "Payments sent" or "Extracto"), or mentions it and the description holds payments the app can read, it also checks each payment in the description against the gate, and adds a comment to that issue that lists the payments it did not clear, with masked accounts only, plus a marker with the counts, so the issue can be found in Jira search. It keeps nothing else from that text.
- **when a bank-detail change is open, looks up what your team already knows about that supplier, as the person viewing the issue:** a Jira search for issues whose text names the supplier, with their assignees and reporters, and, through Atlassian's Teamwork Graph, who commented on those issues and that person's Confluence pages about the supplier with who contributed to them. It sends only the supplier's name to the Jira search and only Atlassian IDs of issues, pages and people to Teamwork Graph, never a bank account. It shows the result only to that person, who sees only what they are allowed to see, and keeps nothing from it.
- **keeps in its app storage** (Forge storage, hosted by Atlassian):
  - for each supplier: the name, the email domains and phone number on file, the verified bank account, any pending change and the supplier's history, each event with the Atlassian account ID of the person who did it and the time;
  - the verification steps recorded on a change, with the Atlassian account ID of the person who recorded each step and the time;
  - the scheduled payments and payment runs it checks, and for each bank-detail change and payment run it tracks, the Atlassian account ID of the person who logged it;
  - the approvals of each payment file, with the approver's Atlassian account ID and the time, signed by the app;
  - the daily limit set for each agent, what each agent's Atlassian account has used that day, and the changes to those limits with the Atlassian account ID of the admin who made each one.
  - for 48 hours after an AI agent is told HOLD, or BLOCK while a supplier has an open change: the day, that change's issue and the Atlassian account ID the agent acted for, so the issue gets one comment a day per agent.
- **writes one policy page in Confluence**, if the app is also installed in Confluence, when someone sets up the demo. It reads that page to link the rules.

The data the demo creates is invented: the companies, people, phone numbers and bank accounts are not real.

## Rovo and MCP

- **Rovo:** if your site uses Rovo, the Payment Gate agent answers questions in Rovo by calling the app's own actions. Rovo is an Atlassian service, provided under your agreement with Atlassian.
- **MCP:** if a site admin turns on the app's tools for MCP clients (they are off by default), an AI client chosen by your organization can call the same actions through Atlassian's MCP server. It receives their answers, for example a supplier's name, the gate's decision and the reasons. What that client does with the answers is governed by your agreement with its provider.
- **What an agent's ask leaves in Jira:** when the gate answers an AI agent (through Rovo or MCP) HOLD, or BLOCK while the supplier has an open bank-detail change, the app adds one comment a day per agent to the issue of that change: whom the agent acted for (mentioned, so Jira notifies that person), what it asked, with the account masked, and the answer with what is still missing. The answer to the agent is the same with or without the comment.

## Who can see the data

- **People on your site** who can see the Jira issues and the app's panels. A bank export forwarded to Jira keeps its full accounts in the issue's description, as it came: keep those issues where only the payments team can see them (a restricted project or an issue security level).
- **Not us.** The version of the app that customers install has no way for the developer to read your app storage.
- **App logs:** the app writes short technical log lines: an issue key, the gate's result, or a short error message that can include a supplier's name. Atlassian's Forge platform may show these lines to the developer under Atlassian's own rules for app logs. We use them only to fix faults.

## Where the data is kept, and for how long

- **Where:** in Atlassian's cloud, as part of your site's Forge app storage, under Atlassian's security and data residency rules for Forge.
- **How long:** until you delete it or uninstall the app. After the app is uninstalled, Atlassian deletes its storage for your site under its Forge rules.
- **Closed Atlassian accounts:** once a week the app reports to Atlassian the Atlassian account IDs it keeps, through Forge's personal data reporting. For each account that Atlassian reports as closed, the app removes that ID from its storage: what is kept under the account itself (an agent's limit, the 48-hour notes) is deleted, and elsewhere the ID is replaced by "closed-account-" and 8 random characters that do not point back to the person. A payment file that person approved then no longer verifies, so it has to be approved again. The app keeps no names or profile pictures of Atlassian accounts: Jira shows them each time a page opens.

## Your choices

- Site admins can uninstall the app at any time.
- Personal data in the app belongs to your organization, which decides what to keep. That includes Atlassian account IDs and supplier contact details. The IDs of closed Atlassian accounts are removed by the app itself (above). For requests about it, contact your site admin. For questions about the app, contact us.

## Contact

Alessandro Lair, through the contact details on the app's Atlassian Marketplace listing, or an issue on [the app's GitHub repository](https://github.com/alessandrorodriguez881/payment-gate-for-jira/issues).

## Changes

If this policy changes, we update this page and its date.
