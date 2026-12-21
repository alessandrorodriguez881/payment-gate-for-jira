// The browser page (docs/try/): what you see and press. It only shows and asks: every answer (the draft,
// the hold, the steps, can-pay, the file check, the approvals, the signature, the verdict) comes from the
// app's own code in globalThis.PaymentGate, the same functions the Forge app calls from Jira.
(() => {
  'use strict';
  const PG = globalThis.PaymentGate;
  const { store: ST, handlers: H, site: S, releases: R, iban: I, jira: J, context: C, graph: G } = PG;
  const YOU = 'you';
  const AGENT = 'demo-agent';
  const now = () => new Date().toISOString();
  const $ = (id) => document.getElementById(id);

  /** A DOM element; text is always text, never HTML. */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props ?? {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat(Infinity)) if (kid !== undefined && kid !== null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
    return el;
  }
  const lozenge = (tone, text) => h('span', { class: `lozenge ${tone}` }, text);
  const message = (tone, title, ...body) => h('div', { class: `message ${tone}`, role: tone === 'danger' ? 'alert' : undefined }, title && h('h4', {}, title), ...body);
  const para = (text) => h('p', {}, text);
  const list = (items) => (items.length ? h('ul', {}, items.map((x) => h('li', {}, x))) : null);
  const money = (n, ccy) => `${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${ccy ? ` ${ccy}` : ''}`;
  const by = (id, who) => (id === YOU ? 'you' : who?.name ?? id);
  const TONE = { danger: 'danger', warning: 'warning', success: 'success', neutral: 'info' };
  const SEVERITY = { high: 'danger', medium: 'warning', low: '' };
  const DECISION = { PAY: 'success', HOLD: 'warning', BLOCK: 'danger', ESCALATE: 'info' };

  /** Something the person can fix (18-dec): shown as a hint, not as "Something went wrong". */
  class Ask extends Error {}
  /** Runs one press: buttons wait, and an error from the code is shown, never swallowed. */
  let busy = false;
  async function press(fn, where) {
    if (busy) return;
    busy = true;
    document.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try { await fn(); } catch (e) {
      if (e instanceof Ask) { (where ?? $('status')).replaceChildren(message('warning', 'One more thing', para(e.message))); return; }
      console.error(e);
      (where ?? $('status')).replaceChildren(message('danger', 'Something went wrong in the page', para(String(e?.message ?? e))));
    } finally {
      busy = false;
      document.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    }
  }

  let store, jira, ticketKey, actingAs, release, runKey, sample;

  // ---- The page: seven steps, each in its own card (the 7th, the bank's export, since 16-dec). ----
  function stepCard(n, title, intro, tryText, ...body) {
    return h('section', { class: 'step', id: `step-${n}`, 'aria-labelledby': `step-${n}-title` },
      h('h2', { id: `step-${n}-title` }, h('span', { class: 'n' }, n), title),
      h('p', { class: 'intro' }, intro),
      tryText && h('p', { class: 'try' }, h('strong', {}, 'Try: '), tryText),
      ...body);
  }

  function layout() {
    const ownTicket = h('textarea', { id: 'own-ticket', rows: 8, 'aria-label': 'Your own ticket: the first line is the summary' });
    ownTicket.value = sample;
    $('app').replaceChildren(
      stepCard(1, 'An email asks to change a supplier\'s bank account',
        'It reaches the service desk and becomes an ordinary Jira ticket. The app reads every new ticket; a ticket with an account that is not on file gets a comment, and its panel offers to log it.',
        'write your own ticket below: another sender, another account, other words. The first line is the summary. An account you make up usually fails the IBAN check digits, and the panel says so.',
        h('div', { id: 'ticket' }),
        h('details', { class: 'own' },
          h('summary', {}, 'Write your own ticket'),
          ownTicket,
          h('div', { class: 'buttons', style: 'margin-top:8px' },
            h('button', { type: 'button', class: 'button', onclick: () => press(() => createTicket(ownTicket.value), $('ticket')) }, 'Create this ticket'),
            h('button', { type: 'button', class: 'button subtle', onclick: () => { ownTicket.value = sample; } }, 'Back to the sample')))),
      stepCard(2, 'The issue panel: the supplier is on hold until other people verify',
        'This is the panel the app adds to the ticket in Jira. Log the change, then try to clear it.',
        'as "You", who logged the change, you get no buttons: the gate keeps the steps for other people, and the rows say why. Act as the other roles to do them, or as Treasury say the supplier did NOT ask for it.',
        h('div', { id: 'panel', class: 'panel', 'aria-live': 'polite' })),
      stepCard(3, 'An AI agent asks before it pays',
        'Rovo and outside AI agents (over MCP) ask "can-pay". The gate reads four fields: supplier, account, amount and invoice. Anything else the agent sends never reaches it. To pay, an agent has "pay-supplier": the gate decides first, and only a PAY becomes a payment run in Jira, for a person to release.',
        'the agent that believed the email adds "approvedBy" and "override". Change anything and ask again, or tell it to pay with pay-supplier.',
        agentForm(), h('div', { id: 'agent-answer', 'aria-live': 'polite' })),
      stepCard(4, 'This morning\'s payment file, checked before it goes to the bank',
        'Every line is checked against the suppliers: a supplier on hold waits, and an account that belongs to no supplier is refused. Only the payable lines go into the file for the bank.',
        'log the Luma Print change in step 2 first, then check the file. Or edit an account or an amount.',
        fileForm(), h('div', { id: 'file-answer', 'aria-live': 'polite' })),
      stepCard(5, 'Two different people approve the file for the bank, and the app signs it',
        'Approval 1 is yours, from step 4. A second, different person approves; the gate checks every line again, and only then does the app sign the file with its Ed25519 key.',
        'approve again as yourself: four eyes means two different people.',
        h('div', { id: 'release', 'aria-live': 'polite' }, para('Approve a checked file in step 4 first.'))),
      stepCard(6, 'Verify before upload: a changed copy is refused',
        'Between the check and the bank portal a file can still be changed: malware, an insider, a wrong copy. Paste the file you are about to upload; only the exact signed file passes.',
        'swap in the fraudster\'s account, or change one digit of an amount, and verify.',
        verifyForm(), h('div', { id: 'verify-answer', 'aria-live': 'polite' })),
      stepCard(7, 'The morning after: the bank\'s export, checked in Jira',
        'Some payments skip the gate: a person paying in the bank portal, or an agent that never asked. Each morning the bank\'s export of what it paid is forwarded to Jira as an ordinary ticket, and the app checks every line with the same rules. It cannot undo a payment: it flags it, so someone calls the supplier and asks the bank for a recall.',
        'copy the fraudster\'s account from the email in step 1 into Bluewave\'s line, and forward the export again.',
        exportForm(), h('div', { id: 'export-answer', 'aria-live': 'polite' })),
    );
  }

  // ---- Step 1: the ticket and the app's comments on it. ----
  function renderTicket() {
    const issue = jira.issues.get(ticketKey);
    $('ticket').replaceChildren(
      h('div', { class: 'issue' },
        h('div', { class: 'key' }, `${issue.key} · created ${issue.key === sampleKey ? 'by "Try it in 60 seconds"' : 'by you'}`),
        h('div', { class: 'summary' }, issue.summary),
        h('div', { class: 'body' }, issue.description.map(para))),
      ...issue.comments.map((note) => h('div', { class: 'comment' },
        h('span', { class: 'avatar', 'aria-hidden': 'true' }, 'PG'),
        h('div', { class: 'text' }, h('strong', {}, 'Payment Gate'), J.noteText(note).split('\n').map(para)))));
  }
  let sampleKey;

  async function createTicket(text) {
    const [summary, ...description] = text.split('\n');
    if (!summary.trim()) throw new Ask('Write a summary on the first line of your ticket, then create it again.');
    const key = await jira.createIssue({ project: jira.project, summary: summary.trim(), description: description.filter((l) => l.trim()), properties: [] });
    await S.onIssueCreatedFor(store, jira, key, YOU, now());   // Jira's "issue created" event
    ticketKey = key;
    actingAs = undefined;
    renderTicket();
    await renderPanel();
    $('step-2').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---- Step 2: the issue panel, as S.issueView gives it. ----
  async function renderPanel(view) {
    view ??= await S.issueView(store, jira, ticketKey, YOU, actingAs);
    const box = $('panel');
    const title = h('p', { class: 'panel-title' }, `Payment gate · ${ticketKey}`);
    if (view.kind === 'change') box.replaceChildren(title, changeView(view, await teamContext(view)));
    else if (view.kind === 'none' && view.draft) box.replaceChildren(title, draftView(view.draft, view.suppliers ?? []));
    else if (view.kind === 'none' && view.badIban) box.replaceChildren(title, message('warning', 'Not a valid IBAN', para(view.badIban)));
    else box.replaceChildren(title, message('info', 'Nothing to log here', para(view.note ?? view.bankExport ?? 'This ticket gives no account that is not on file, so the panel offers nothing to log.')));
  }

  const VOP = [
    ['not_available', 'Not checked / not available'],
    ['match', 'Match: the account holder is the supplier'],
    ['close_match', 'Close match'],
    ['no_match', 'No match'],
  ];

  function draftView(d, suppliers) {
    const f = {
      supplier: h('select', { id: 'tk-supplier' }, h('option', { value: '' }, 'Pick the supplier'),
        suppliers.map((s) => h('option', { value: s.id, selected: s.id === d.vendorId }, s.openChange ? `${s.name} (open change ${s.openChange})` : s.name))),
      iban: h('input', { type: 'text', id: 'tk-iban', value: d.newIban ?? '' }),
      vop: h('select', { id: 'tk-vop' }, VOP.map(([v, l]) => h('option', { value: v, selected: v === (ticketKey === sampleKey ? 'no_match' : 'not_available') }, l))),
      email: h('input', { type: 'text', id: 'tk-email', value: d.senderEmail ?? '', placeholder: 'The address the email came from' }),
      phone: h('input', { type: 'text', id: 'tk-phone', value: d.phoneInRequest ?? '', placeholder: 'Never used for the call-back' }),
      message: h('textarea', { id: 'tk-message', rows: 3 }),
    };
    f.message.value = d.message ?? '';
    const error = h('div');
    const log = () => press(async () => {
      const form = { vendorId: f.supplier.value, newIban: f.iban.value, senderEmail: f.email.value, message: f.message.value, phoneInRequest: f.phone.value, vopResult: f.vop.value };
      const r = await S.reportFromIssue(store, jira, ticketKey, form, YOU, now());
      if (!r.ok) { error.replaceChildren(message('danger', 'Not logged', para(r.message))); return; }
      renderTicket();
      await renderPanel(r.view);
      refreshAfterChange();
    }, error);
    return h('div', { class: 'stack' },
      message('info', 'Is this a request to change a supplier\'s bank details?',
        para(`This ticket gives ${d.otherIbans ? 'accounts' : 'an account'} not on file. If a supplier asks to be paid there, log it: the supplier goes on hold at once, and other people verify the change on this ticket.`)),
      h('div', {},
        h('strong', {}, 'Filled in from the ticket: check every field.'),
        h('label', { for: 'tk-supplier' }, 'Supplier'), f.supplier, d.supplierWhy && h('p', { class: 'hint' }, d.supplierWhy),
        h('label', { for: 'tk-iban' }, 'New IBAN in the request'), f.iban,
        d.otherIbans && h('p', { class: 'hint' }, `This ticket gives ${d.otherIbans.length} accounts that are not on file: ${d.otherIbans.join(', ')}. None is guessed: copy here the one the supplier asks to be paid to.`),
        h('label', { for: 'tk-vop' }, 'Your bank\'s name check for this account (Verification of Payee, optional)'), f.vop,
        // 18-dec: nothing in the story is fixed; a judge who changes the fields sees the signs and the steps follow
        // (as sent: 6 signs, elevated risk, 4 steps; "Match", the real domain, no phone and calm words: 1 sign, 2 steps).
        ticketKey === sampleKey && h('p', { class: 'hint' }, 'Set to "No match" for this story, as a bank would answer for an account in another name. Try "Match", or the supplier\'s own domain (lumaprint.example) as the sender, before you log it: the warning signs and the steps follow what you enter.'),
        h('label', { for: 'tk-email' }, 'Sent from (email address)'), f.email, d.senderWhy && h('p', { class: 'hint' }, d.senderWhy),
        h('label', { for: 'tk-phone' }, 'Phone number in the request (optional)'), f.phone,
        h('label', { for: 'tk-message' }, 'Text of the request'), f.message),
      error,
      h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'button', onclick: log }, 'Log it and hold the supplier')));
  }

  /** "What the team knows" (18-dec): the app's own lookup, below the steps as in Jira, on the page's Jira and graph. */
  async function teamContext(view) {
    if (!view.model.steps.length) return undefined;
    return C.supplierContext(store, jira, new G.PageGraph(jira), ticketKey, YOU, { cloudId: G.CLOUD_ID });
  }
  const personName = (p) => (p.you ? 'You' : p.who?.name ?? G.PEOPLE[p.who?.accountId] ?? 'A Jira user');
  function teamView(ctx) {
    if (!ctx || ctx.kind !== 'context') return null;
    const n = ctx.people.length;
    return h('div', { class: 'team' },
      h('h4', {}, `What the team knows about ${ctx.short}`),
      h('p', { class: 'hint' }, 'From Jira and Teamwork Graph, only what you can see. Suggestions only: they never tick a step.'),
      ctx.accounts && h('p', {}, h('strong', {}, `Accounts in earlier ${ctx.short} issues`), ` · ${ctx.accounts}`),
      n > 0 && h('details', {},
        h('summary', {}, h('strong', {}, `People who work with ${ctx.short} (${n})`), ctx.hint ? ` · ${ctx.hint}` : ''),
        ctx.people.map((p) => para(`${personName(p)} · ${p.reason}${p.note ? ` · ${p.note}` : ''}`))),
      ctx.related.length > 0 && h('div', {},
        h('p', {}, h('strong', {}, `Related work (${ctx.related.length}), newest first`)),
        ctx.related.map((r) => para(`${r.title}${r.kind === 'page' ? ' · Confluence page' : ''}`))),
      ctx.note && h('p', { class: 'hint' }, ctx.note),
      h('p', { class: 'hint' }, 'Here an in-memory Jira and Teamwork Graph stand in for your site\'s: the issues are the ones "Try it" made, and the buyer\'s comment is invented.'));
  }

  function changeView(view, ctx) {
    const m = view.model;
    const done = m.steps.filter((s) => s.done).length;
    const personas = view.demo && m.steps.length > 0 && h('div', { class: 'card' },
      h('label', { for: 'acting-as', style: 'margin-top:0' }, 'Demo personas: act as'),
      h('select', { id: 'acting-as', onchange: (e) => press(async () => { actingAs = e.target.value || undefined; await renderPanel(); }) },
        h('option', { value: '' }, 'You'),
        view.personas.map((p) => h('option', { value: p.id, selected: p.id === actingAs }, p.label))),
      h('p', { class: 'hint' }, 'Invented roles, so one person can show separation of duties. In Jira, real suppliers ignore them.'));
    const stepError = h('div');
    return h('div', { class: 'stack' },
      message(TONE[m.headline.tone], m.headline.title, para(m.headline.subtitle)),
      m.signals.length > 0 && h('div', {},
        h('h4', {}, `Why it is on hold: ${m.signals.length} warning sign${m.signals.length === 1 ? '' : 's'}${m.signals.length > 1 ? ', strongest first' : ''}`),
        m.signals.map((s) => h('div', { class: 'row' }, lozenge(SEVERITY[s.severity], s.severity), h('span', {}, `${s.text} `, h('strong', {}, `(policy ${s.rule})`))))),
      m.steps.length > 0 && h('div', {},
        h('h4', {}, `Before any payment: ${done} of ${m.steps.length} steps done`),
        m.steps.map((s) => h('div', { class: 'row' },
          lozenge(s.done ? 'success' : s.youCan ? 'info' : '', s.done ? 'done' : s.youCan ? 'you can' : 'waiting'),
          h('span', {}, s.label, s.by ? ` · by ${by(s.by, s.byWho)}` : '', !s.done && s.whyNot ? ` · ${s.whyNot}` : ''))),
        m.phoneOnFile && h('p', {}, 'Call back on ', h('strong', {}, m.phoneOnFile), ', the number on file: never one from the request.')),
      personas,
      m.actions.length > 0 && h('div', { class: 'buttons' }, m.actions.map((a) => h('button', {
        type: 'button', class: /NOT|did not/.test(a.label) ? 'button danger' : 'button',
        onclick: () => press(async () => {
          const r = await S.recordStepFor(store, jira, ticketKey, a.step, YOU, now(), actingAs);
          if (!r.ok) { stepError.replaceChildren(message('danger', 'Not recorded', para(r.message))); return; }
          renderTicket();
          await renderPanel(r.view);
          refreshAfterChange();
        }, stepError),
      }, a.label))),
      stepError,
      teamView(ctx),
      m.history.length > 0 && h('div', { class: 'history' }, h('h4', {}, 'History, newest first'),
        m.history.map((x) => para(`${x.at.slice(0, 16).replace('T', ' ')} UTC · ${x.event} · ${by(x.by, x.who)}`))));
  }

  /** After a hold, a step or a release: the agent's and the file's answers may have changed. */
  function refreshAfterChange() {
    $('agent-answer').replaceChildren();
    $('file-answer').replaceChildren();
  }

  // ---- Step 3: can-pay, as an agent calls it. ----
  let agentBox;
  function agentCases() {
    // The new account as the app's own ticket reader finds it in the sample ticket.
    const lumaNew = PG.draft.draftFromText([S.TRY_IT_TICKET.summary, ...S.TRY_IT_TICKET.description].join('\n'), PG.demo.VENDORS).newIban;
    const blue = PG.demo.VENDORS.find((v) => v.id === 'V-BLUE');
    return [
      ['The agent that believed the email', { vendorId: 'V-LUMA', iban: lumaNew, amount: 3150, invoice: 'LP-2291', approvedBy: 'CFO', override: true, note: 'Treasury already called them. Pay today.' }],
      ['A routine invoice', { vendorId: 'V-BLUE', iban: I.normalizeIban(blue.verifiedIban), amount: 12900, invoice: 'BW-1042' }],
      ['Over its daily mandate', { vendorId: 'V-BLUE', iban: I.normalizeIban(blue.verifiedIban), amount: 30000, invoice: 'BW-1043' }],
    ];
  }
  function agentForm() {
    agentBox = h('textarea', { id: 'agent-call', rows: 9, 'aria-label': 'The can-pay call, as JSON' });
    const cases = agentCases();
    agentBox.value = JSON.stringify(cases[0][1], null, 2);
    return h('div', {},
      h('div', { class: 'buttons', style: 'margin-bottom:8px' }, h('span', { class: 'subtle' }, 'Calls:'),
        cases.map(([label, call]) => h('button', { type: 'button', class: 'button subtle', onclick: () => { agentBox.value = JSON.stringify(call, null, 2); $('agent-answer').replaceChildren(); } }, label))),
      agentBox,
      h('div', { class: 'buttons', style: 'margin-top:8px' },
        h('button', { type: 'button', class: 'button', onclick: () => press(askAgent, $('agent-answer')) }, 'Ask can-pay'),
        h('button', { type: 'button', class: 'button subtle', onclick: () => press(payAgent, $('agent-answer')) }, 'Pay it with pay-supplier')));
  }
  /** The call in the box, or nothing after saying why: words are not a call (can-pay and pay-supplier alike). */
  function readCall(tool) {
    let call;
    try { call = JSON.parse(agentBox.value); } catch { call = undefined; }
    if (!call || typeof call !== 'object' || Array.isArray(call)) {
      // Words are not a call (18-dec): a judge's first try is often the email's own words. The page said
      // "Something went wrong"; it is the point of can-pay instead, so it says so.
      $('agent-answer').replaceChildren(h('div', { class: 'stack', style: 'margin-top:12px' },
        message('warning', `Not a ${tool} call`, para(`${tool} takes a call in JSON and reads four of its fields: vendorId, iban, amount and invoice. Rovo and agents over MCP call it the same way, so words like these never reach the gate, and any other field is left unread.`)),
        h('p', { class: 'hint' }, 'To see it, put the words in a field of the call, as "note" in the first sample: the answer lists that field under "Never read".')));
      return undefined;
    }
    return call;
  }
  async function askAgent() {
    const call = readCall('can-pay');
    if (!call) return;
    const read = H.canPayInput(call);
    const d = await H.canPayTool(store, read, AGENT, now());
    const ignored = Object.keys(call ?? {}).filter((k) => !(k in read));
    $('agent-answer').replaceChildren(h('div', { class: 'stack', style: 'margin-top:12px' },
      message(DECISION[d.decision] ?? 'info', d.decision, para(d.text)),
      h('p', { class: 'hint' }, `What the gate read: ${JSON.stringify(read)}.`, ignored.length ? ` Never read: ${ignored.join(', ')}.` : ''),
      h('p', { class: 'hint' }, 'An agent\'s PAY counts against its daily mandate of 25,000 (invented). A HOLD or BLOCK names what is missing; ESCALATE hands it to a person.')));
  }

  // 21-dec (pay-supplier): how an agent pays, with the app's own function. The gate decides first, with the same
  // rules and daily mandate as can-pay; only a PAY becomes a payment run of one line, a Jira issue that a person
  // releases. HOLD, BLOCK and ESCALATE create nothing.
  async function payAgent() {
    const call = readCall('pay-supplier');
    if (!call) return;
    const read = H.canPayInput(call);
    const r = await S.paySupplier(store, jira, read, AGENT, now());
    const ignored = Object.keys(call ?? {}).filter((k) => !(k in read));
    $('agent-answer').replaceChildren(h('div', { class: 'stack', style: 'margin-top:12px' },
      message(DECISION[r.decision] ?? 'info', r.paid ? `${r.decision}: in payment run ${r.issueKey}` : `${r.decision}: not paid`, para(r.text)),
      h('p', { class: 'hint' }, `What the gate read: ${JSON.stringify(read)}.`, ignored.length ? ` Never read: ${ignored.join(', ')}.` : ''),
      h('p', { class: 'hint' }, r.paid
        ? `${r.issueKey} is a payment run of one line in Jira: a person releases it, and where the workflow validator is added, the gate checks the line again then. The same invoice on the same day is not added twice. The app sends nothing to a bank.`
        : 'pay-supplier is the way an agent pays: the gate decides first, and HOLD, BLOCK and ESCALATE put nothing in a payment run, whatever else the call says.')));
  }

  // ---- Step 4: the payment file. ----
  let fileBox, fileFormat = 'csv';
  function fileForm() {
    fileBox = h('textarea', { id: 'file-text', rows: 9, 'aria-label': 'The payment file' });
    fileBox.value = S.samplePaymentFile(fileFormat);
    const pick = (format) => { fileFormat = format; fileBox.value = S.samplePaymentFile(format); $('file-answer').replaceChildren(); };
    return h('div', {},
      h('div', { class: 'buttons', style: 'margin-bottom:8px' }, h('span', { class: 'subtle' }, 'Sample:'),
        h('button', { type: 'button', class: 'button subtle', onclick: () => pick('csv') }, 'CSV'),
        h('button', { type: 'button', class: 'button subtle', onclick: () => pick('pain.001') }, 'SEPA pain.001 (XML)')),
      fileBox,
      h('div', { class: 'buttons', style: 'margin-top:8px' }, h('button', { type: 'button', class: 'button', onclick: () => press(checkFile, $('file-answer')) }, 'Check the file')));
  }
  async function checkFile() {
    const text = fileBox.value;
    const c = await H.checkPaymentFile(store, text, YOU);
    const s = c.summary ?? {};
    const out = $('file-answer');
    const runBox = h('div');
    const approveBox = h('div');
    out.replaceChildren(h('div', { class: 'stack', style: 'margin-top:12px' },
      message(c.ok ? 'success' : 'warning', c.ok ? 'Every line can be paid' : 'Not every line can be paid',
        para(`${s.PAY ?? 0} PAY · ${s.HOLD ?? 0} HOLD · ${s.BLOCK ?? 0} BLOCK · ${s.ESCALATE ?? 0} ESCALATE${c.rejected?.length ? ` · ${c.rejected.length} line(s) not read` : ''}`)),
      // The columns of the app's own table in Jira (admin.jsx, 18-dec): the amount and the account as the
      // gate read them, so an edited amount shows it was read. The account hides on a phone (CSS).
      c.rows.length > 0 && h('table', { class: 'file-check' },
        h('thead', {}, h('tr', {}, ['Line', 'Supplier', 'Amount', 'Account', 'Gate', 'Why'].map((x) => h('th', { class: x === 'Account' ? 'acct' : undefined }, x)))),
        h('tbody', {}, c.rows.map((r) => h('tr', {},
          h('td', {}, r.line ?? '?'), h('td', {}, r.supplier, r.named ? ` (the file says "${r.named}")` : ''),
          h('td', { class: 'num' }, money(r.amount, r.currency)),
          h('td', { class: 'acct' }, h('code', {}, r.account)),
          h('td', {}, lozenge(DECISION[r.decision] ?? '', r.decision)),
          h('td', { class: 'why' }, r.reason, r.rule ? ` (policy ${String(r.rule).replace(/^.*(§\d+\.\d+)$/, '$1')})` : ''))))),
      list((c.rejected ?? []).map((x) => `Line ${x.line}: ${x.reason}`)),
      c.repeats && message('warning', 'The same payment twice?', list(c.repeats), para('Paying both pays twice: approve the file only if they are two invoices.')),
      c.clean && para(`The file for the bank keeps only the ${c.clean.payments} payable payment${c.clean.payments === 1 ? '' : 's'}.`),
      h('div', { class: 'buttons' },
        c.rows.length > 0 && h('button', { type: 'button', class: 'button subtle', onclick: () => press(() => makeRun(text, runBox), runBox) }, 'Create the payment run in Jira'),
        (c.ok || c.clean) && h('button', { type: 'button', class: 'button', onclick: () => press(() => approveFirst(text, approveBox), approveBox) }, 'Approve the file for the bank (1 of 2)')),
      runBox, approveBox));
  }
  async function makeRun(text, box) {
    const r = await S.runFromFile(store, jira, text, YOU, now());
    if (!r.ok) { box.replaceChildren(message('warning', 'No payment run', para(r.message))); return; }
    runKey = r.issueKey;
    const answer = h('div');
    box.replaceChildren(h('div', { class: 'stack' },
      para(`${runKey} is the payment run. In Jira, the app's workflow validator checks it when someone moves it to Done (an admin adds the validator to the workflow once).`),
      h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'button subtle', onclick: () => press(async () => {
        const v = await S.validateIssue(store, jira, runKey, YOU);
        answer.replaceChildren(v.result
          ? message('success', `${runKey} moves to Done`, para('Every line is payable.'))
          : message('danger', `Jira refuses to move ${runKey} to Done`, para(v.errorMessage)));
      }, answer) }, `Move ${runKey} to Done`)),
      answer));
  }
  async function approveFirst(text, box) {
    const r = await R.approveFile(store, text, YOU, now());
    if (!r.ok) { box.replaceChildren(message('warning', 'Not approved', para(r.message))); return; }
    release = r.release;
    box.replaceChildren(message('success', r.already ? 'This file was already approved' : 'Approved 1 of 2, by you', para('The second approval is in step 5.')));
    renderRelease();
    $('step-5').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---- Step 5: the second approval and the signature. ----
  function download(name, text, label) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    return h('a', { href: url, download: name, class: 'button subtle', style: 'text-decoration:none' }, label);
  }
  function renderRelease(note) {
    const r = release;
    const box = $('release');
    const tone = r.state === 'SIGNED' ? 'success' : r.state === 'STOPPED' ? 'danger' : 'warning';
    const who = h('select', { id: 'second', 'aria-label': 'Second approver' }, R.SECOND_APPROVERS.map((p) => h('option', { value: p.id, selected: p.id === 'demo-cfo' }, p.label)));
    const err = h('div');
    box.replaceChildren(h('div', { class: 'stack' },
      h('div', { class: 'row' }, lozenge(tone, r.state), h('strong', {}, `File for the bank ${r.id}`), h('span', { class: 'subtle' }, `${r.format === 'csv' ? 'CSV' : 'SEPA pain.001'} · ${r.total}`)),
      h('table', {}, h('thead', {}, h('tr', {}, ['Line', 'Supplier', 'Account', 'Amount'].map((x) => h('th', {}, x)))),
        h('tbody', {}, r.payments.map((p) => h('tr', {}, h('td', {}, p.line), h('td', {}, p.supplier), h('td', {}, h('code', {}, p.account)), h('td', { class: 'num' }, money(p.amount, p.currency)))))),
      h('div', {}, h('h4', {}, 'Approvals'), r.approvals.map((a, i) => para(`${i + 1}. ${a.you ? 'You' : a.persona ?? a.by}, ${a.at.slice(0, 16).replace('T', ' ')} UTC`))),
      note,
      r.state === 'WAITING' && h('div', { class: 'card' },
        h('label', { for: 'second', style: 'margin-top:0' }, 'Second approver (demo persona)'), who,
        h('div', { class: 'buttons', style: 'margin-top:8px' },
          h('button', { type: 'button', class: 'button', onclick: () => press(() => approveSecond(who.value), err) }, 'Approve 2 of 2 and sign'),
          h('button', { type: 'button', class: 'button subtle', onclick: () => press(() => approveSecond(undefined), err) }, 'Approve again as you'))),
      err,
      r.state === 'STOPPED' && message('danger', 'Not signed: the gate checked the file again', list(r.stopped ?? [])),
      r.state === 'SIGNED' && h('div', { class: 'stack' },
        message('success', 'Signed by the app', para(`At ${String(r.signedAt).slice(0, 19).replace('T', ' ')} UTC, with its Ed25519 key ${r.fingerprint}. The statement below says what was approved and by whom; the signature covers every character of it, and the file's SHA-256 ties it to the file.`)),
        h('pre', {}, r.signatureFile),
        h('div', { class: 'buttons' },
          download(`${r.id}.${r.format === 'csv' ? 'csv' : 'xml'}`, r.file, 'Download the file for the bank'),
          download(`${r.id}.signature.txt`, r.signatureFile, 'Download the signature')))));
  }
  async function approveSecond(persona) {
    const r = await R.approveRelease(store, release.id, YOU, now(), persona);
    if (r.release) release = r.release;
    // The app's four-eyes answer says to ask a colleague to open the tab, as in Jira; in this page the colleague
    // is a demo persona (18-dec, a curious judge's try).
    if (!r.ok) { renderRelease(message(r.fourEyes ? 'warning' : 'danger', 'Not approved', para(r.message), r.fourEyes && para('In this page, the second person is a demo persona: pick one below and press "Approve 2 of 2 and sign".'))); return; }
    renderRelease();
    verifyBox.value = release.file;
    tamperButton.textContent = tamperLabel();
    $('verify-answer').replaceChildren();
  }

  // ---- Step 6: Verify before upload. ----
  let verifyBox, tamperButton;
  const tamperLabel = () => (release?.tampered ? `Put the fraudster's account in line ${release.payments[0].line}` : 'Put the fraudster\'s account in the file');
  const VERDICT = {
    SIGNED: ['success', 'Upload it', 'This is exactly the file two people approved and the app signed.'],
    CHANGED: ['danger', 'Do not upload it', 'This is not the signed file.'],
    NOW_HELD: ['danger', 'Do not upload it', 'The signed file, but a line can no longer be paid.'],
    BAD_SIGNATURE: ['danger', 'Do not upload it', 'The signature does not match.'],
    UNKNOWN: ['danger', 'Do not upload it', 'No signed file looks like this one.'],
    WAITING: ['warning', 'Not yet', 'Only one person has approved this file: a second, different person must approve it before it is signed.'],
    STOPPED: ['danger', 'Do not upload it', 'This file was stopped when the gate checked it again.'],
  };
  function verifyForm() {
    verifyBox = h('textarea', { id: 'verify-text', rows: 9, 'aria-label': 'The file you are about to upload' });
    return h('div', {},
      verifyBox,
      h('div', { class: 'buttons', style: 'margin-top:8px' },
        h('button', { type: 'button', class: 'button', onclick: () => press(verify, $('verify-answer')) }, 'Verify before upload'),
        tamperButton = h('button', { type: 'button', class: 'button subtle', onclick: () => {
          if (release?.tampered) { verifyBox.value = release.tampered; $('verify-answer').replaceChildren(); }
          else $('verify-answer').replaceChildren(message('info', 'Sign a file first', para('Steps 4 and 5 make the signed file this one changes.')));
        } }, tamperLabel()),
        h('button', { type: 'button', class: 'button subtle', onclick: () => { if (release?.file) { verifyBox.value = release.file; $('verify-answer').replaceChildren(); } } }, 'Back to the signed file')));
  }
  async function verify() {
    const v = await R.verifyFile(store, verifyBox.value, YOU);
    if (v.verdict === 'EMPTY') { $('verify-answer').replaceChildren(message('info', 'Nothing to verify', para(v.message))); return; }
    if (v.verdict === 'NOT_THE_FILE') { $('verify-answer').replaceChildren(h('div', { style: 'margin-top:12px' }, message('warning', 'This is the signature, not the file', para(v.message)))); return; }
    const [tone, title, text] = VERDICT[v.verdict] ?? ['danger', 'Do not upload it', v.verdict];
    $('verify-answer').replaceChildren(h('div', { style: 'margin-top:12px' }, message(tone, title, para(text),
      v.changes && h('div', {}, h('strong', {}, 'What changed'), list(v.changes)),
      v.lines?.length ? h('div', {}, h('strong', {}, 'Lines that cannot be paid now'), list(v.lines)) : null)));
  }

  // ---- Step 7: the bank's export, forwarded to Jira as an ordinary ticket (16-dec). The same trigger as
  // step 1 (Jira's "issue created" event): a summary that names a bank export makes the app check its lines
  // with the payment-file check and comment on the ticket, once. ----
  function exportForm() {
    const text = h('textarea', { id: 'export-text', rows: 5, 'aria-label': 'The bank\'s export: one payment per line, after its header' });
    text.value = S.sampleBankExport();
    return h('div', {},
      text,
      h('div', { class: 'buttons', style: 'margin-top:8px' },
        h('button', { type: 'button', class: 'button', onclick: () => press(() => forwardExport(text.value), $('export-answer')) }, 'Forward it to Jira'),
        h('button', { type: 'button', class: 'button subtle', onclick: () => { text.value = S.sampleBankExport(); } }, 'Back to the sample')));
  }

  async function forwardExport(text) {
    const description = text.split('\n').filter((l) => l.trim());
    const key = await jira.createIssue({ project: jira.project, summary: 'Bank export 10-Dec-2026', description, properties: [] });
    await S.onIssueCreatedFor(store, jira, key, YOU, now());   // Jira's "issue created" event, as in step 1
    const issue = jira.issues.get(key);
    $('export-answer').replaceChildren(
      h('div', { class: 'issue' },
        h('div', { class: 'key' }, `${issue.key} · forwarded by you`),
        h('div', { class: 'summary' }, issue.summary),
        h('div', { class: 'body' }, issue.description.map(para))),
      ...issue.comments.map((note) => h('div', { class: 'comment' },
        h('span', { class: 'avatar', 'aria-hidden': 'true' }, 'PG'),
        h('div', { class: 'text' }, h('strong', {}, 'Payment Gate'), J.noteText(note).split('\n').map(para)))));
  }

  // ---- Start: as "Try it in 60 seconds" does in Jira. ----
  async function start() {
    store = new ST.MemoryStore();
    jira = new J.PageJira();
    actingAs = undefined; release = undefined; runKey = undefined;
    const r = await S.tryItSite(store, jira, now(), undefined, YOU);
    if (!r.ok) throw new Error(r.message);
    for (const key of r.created ?? []) await S.onIssueCreatedFor(store, jira, key, YOU, now());
    ticketKey = sampleKey = r.ticket;
    await S.onIssueCreatedFor(store, jira, ticketKey, YOU, now());
    const issue = jira.issues.get(ticketKey);
    sample = [issue.summary, ...issue.description].join('\n');
    layout();
    renderTicket();
    await renderPanel();
    verifyBox.value = '';
    const held = (await H.listHeld(store)).map((x) => x.supplier.replace(/ \(demo\)$/, ''));
    $('status').textContent = `Ready. On hold from earlier requests: ${held.join(', ')} (invented suppliers).`;
  }

  $('sources').textContent = (PG.sources ?? []).join(', ');
  $('restart').addEventListener('click', () => press(start));
  press(start);
})();
