// Issue panel (UI Kit). It only renders what the resolver returns; every rule lives in the backend.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, Heading, Inline, Label, Link, Lozenge, SectionMessage, Select, Spinner, Stack, Strong, Text, TextArea, Textfield, User, xcss,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

const TONE = { danger: 'error', warning: 'warning', success: 'success', neutral: 'information' };
const SEVERITY = { high: 'removed', medium: 'moved', low: 'default' };
const DECISION = { PAY: 'success', HOLD: 'moved', BLOCK: 'removed', ESCALATE: 'inprogress' };
// Lozenges keep their width next to long text (on the site they were cut to "wa...").
const tag = xcss({ flexShrink: 0 });
const card = xcss({ padding: 'space.100', borderRadius: 'radius.medium', backgroundColor: 'color.background.neutral.subtle' });

const money = (n) => Number(n).toLocaleString('en-US');

// A call that failed in Forge or Jira (not an answer of the gate): what happened, and what to do (14-dec, night).
const why = (e) => String(e?.message ?? e).replace(/^Error:\s*/, '').slice(0, 120);
const failed = (e) => `The app did not answer (${why(e)}). Press the button again; if it keeps failing, reload the issue.`;
// "AP-POL-07 Supplier bank detail changes §3.2" → "§3.2"; linked to its section of the Confluence policy page when there is one.
const Rule = ({ rule, url }) => {
  const short = `policy ${String(rule).replace(/^.*(§\d+\.\d+)$/, '$1')}`;
  return url ? <Link href={url} openNewTab>({short})</Link> : <Strong>({short})</Strong>;
};

// A real account by its name and avatar (UI Kit User, inline inside Text); a demo persona by its role.
const Who = ({ who, raw }) => (who?.accountId ? <User accountId={who.accountId} /> : <Strong>{who?.name ?? raw}</Strong>);

// At a glance (AI review of 14-dec, night: "a long panel"): the strongest signs, the newest work and the newest
// history first; the rest is one click away, and every heading still says how many there are.
const FIRST = 3;
const More = ({ open, onToggle, more, less }) => (
  <Box><Button appearance="subtle" spacing="compact" onClick={onToggle}>{open ? less : more}</Button></Box>
);

// What the team already knows about the supplier (11-dec): people and related work from a Jira search and
// Teamwork Graph, read as the person looking. Read-only suggestions: the steps above stay the gate's.
function TeamContext({ ctx, onAsk }) {
  const [showPeople, setShowPeople] = useState(false);
  const [allRelated, setAllRelated] = useState(false);
  if (ctx === undefined) return <Spinner size="small" label="Looking for what the team knows about this supplier" />;
  if (ctx.kind === 'failed') return <Text size="small" color="color.text.subtlest">Teamwork Graph had nothing on this supplier yet.</Text>;
  if (ctx.kind !== 'context') return null;
  const n = ctx.people.length;
  const related = allRelated ? ctx.related : ctx.related.slice(0, FIRST);
  return (
    <Stack space="space.050">
      <Heading size="small">{`What the team knows about ${ctx.short}`}</Heading>
      <Text size="small" color="color.text.subtlest">From Jira and Teamwork Graph, only what you can see. Suggestions only: they never tick a step.</Text>
      {ctx.accounts && <Text><Strong>{`Accounts in earlier ${ctx.short} issues`}</Strong> · {ctx.accounts}</Text>}
      {n > 0 && <Text><Strong>{`People who work with ${ctx.short} (${n})`}</Strong>{ctx.hint ? ` · ${ctx.hint}` : ''}</Text>}
      {showPeople && ctx.people.map((p, i) => (
        <Text key={`p-${i}`}>{p.you ? <Strong>You</Strong> : <Who who={p.who} />} · {p.reason}{p.note ? ` · ${p.note}` : ''}</Text>
      ))}
      {n > 0 && <More open={showPeople} onToggle={() => setShowPeople((x) => !x)} more={n === 1 ? 'Show who' : `Show the ${n} people`} less="Hide the people" />}
      {ctx.related.length > 0 && <Text><Strong>{`Related work (${ctx.related.length}), newest first`}</Strong></Text>}
      {related.map((r, i) => (
        <Text key={`r-${i}`}><Link href={r.url} openNewTab>{r.title}</Link>{r.kind === 'page' ? ' · Confluence page' : ''}{r.updated ? ` · updated ${String(r.updated).slice(0, 10)}` : ''}</Text>
      ))}
      {ctx.related.length > FIRST && <More open={allRelated} onToggle={() => setAllRelated((x) => !x)} more={`Show all ${ctx.related.length}`} less={`Show the newest ${FIRST} only`} />}
      {ctx.note && <Text size="small" color="color.text.subtlest">{ctx.note}</Text>}
      {ctx.needsConsent && <Box><Button appearance="subtle" onClick={onAsk}>Allow access</Button></Box>}
    </Stack>
  );
}

function ChangeView({ view, onStep, busy, actingAs, setActingAs, context, onAsk }) {
  const m = view.model;
  const options = [{ label: 'You (your real account)', value: '' }, ...view.personas.map((p) => ({ label: p.label, value: p.id }))];
  const done = m.steps.filter((s) => s.done).length;
  const [allSigns, setAllSigns] = useState(false);
  const [allHistory, setAllHistory] = useState(false);
  const signs = allSigns ? m.signals : m.signals.slice(0, FIRST); // already strongest first (panel-model.ts)
  const history = allHistory ? m.history : m.history.slice(0, FIRST); // newest first
  // Order (design review, 13-dec): status, why, what is still missing, who acts, the buttons. The demo
  // personas sit next to the buttons they change, not between the status and the reasons.
  return (
    <Stack space="space.200">
      <SectionMessage title={m.headline.title} appearance={TONE[m.headline.tone]}>
        <Text>{m.headline.subtitle}</Text>
      </SectionMessage>

      {m.signals.length > 0 && (
        <Stack space="space.100">
          <Heading size="small">{`Why it is on hold: ${m.signals.length} warning sign${m.signals.length === 1 ? '' : 's'}${m.signals.length > 1 ? ', strongest first' : ''}`}</Heading>
          {signs.map((s, i) => (
            <Inline key={i} space="space.100" alignBlock="start">
              <Box xcss={tag}><Lozenge appearance={SEVERITY[s.severity]}>{s.severity}</Lozenge></Box>
              <Text>{s.text} <Rule rule={s.rule} url={s.ruleUrl} /></Text>
            </Inline>
          ))}
          {m.signals.length > FIRST && <More open={allSigns} onToggle={() => setAllSigns((x) => !x)} more={`Show the other ${m.signals.length - FIRST}`} less={`Show the strongest ${FIRST} only`} />}
        </Stack>
      )}

      {m.steps.length > 0 && (
        <Stack space="space.100">
          <Heading size="small">{`Before any payment: ${done} of ${m.steps.length} steps done`}</Heading>
          {m.steps.map((s, i) => (
            <Inline key={i} space="space.100" alignBlock="start">
              <Box xcss={tag}><Lozenge appearance={s.done ? 'success' : s.youCan ? 'inprogress' : 'default'}>{s.done ? 'done' : s.youCan ? 'you can' : 'waiting'}</Lozenge></Box>
              <Text>{s.label}{s.by ? <> · by <Who who={s.byWho} raw={s.by} /></> : ''}{!s.done && s.whyNot ? ` · ${s.whyNot}` : ''}</Text>
            </Inline>
          ))}
          {m.phoneOnFile && <Text>Call back on <Strong>{m.phoneOnFile}</Strong>, the number on file: never one from the request.</Text>}
        </Stack>
      )}

      {view.demo && m.steps.length > 0 && (
        <Box xcss={card}>
          <Stack space="space.050">
            <Label labelFor="acting-as">Demo personas: act as</Label>
            <Select
              inputId="acting-as"
              options={options}
              value={options.find((o) => o.value === (actingAs ?? '')) ?? options[0]}
              onChange={(o) => setActingAs(o?.value || undefined)}
            />
            <Text size="small" color="color.text.subtlest">Invented roles, so one account can show separation of duties. Real suppliers ignore them.</Text>
          </Stack>
        </Box>
      )}

      {m.actions.length > 0 && (
        // One button per line: in a row (ButtonGroup) they could not wrap, and in the narrow issue
        // sidebar the row made the whole panel wider than the sidebar, cutting every line (28-nov).
        <Stack space="space.100" alignInline="start">
          {m.actions.map((a, i) => (
            <Button key={i} isDisabled={busy} appearance={/NOT|did not/.test(a.label) ? 'danger' : 'primary'} onClick={() => onStep(a.step)}>
              {a.label}
            </Button>
          ))}
        </Stack>
      )}

      {m.steps.length > 0 && <TeamContext ctx={context} onAsk={onAsk} />}

      {m.history.length > 0 && (
        <Stack space="space.050">
          <Heading size="xsmall">{m.history.length > FIRST ? `History (${m.history.length}), newest first` : 'History'}</Heading>
          {history.map((h, i) => <Text key={i} size="small" color="color.text.subtle">{h.at.slice(0, 16).replace('T', ' ')} UTC · {h.event} · <Who who={h.who} raw={h.by} /></Text>)}
          {m.history.length > FIRST && <More open={allHistory} onToggle={() => setAllHistory((x) => !x)} more={`Show all ${m.history.length}`} less={`Show the newest ${FIRST} only`} />}
        </Stack>
      )}
    </Stack>
  );
}

const VOP = [
  { label: 'Not checked / not available', value: 'not_available' },
  { label: 'Match: the account holder is the supplier', value: 'match' },
  { label: 'Close match', value: 'close_match' },
  { label: 'No match', value: 'no_match' },
];

// An ordinary ticket whose text has an account that is not on file (an email to the service desk, 8-dec):
// the app's form, filled in from the ticket. A person checks every field; nothing is held until they log it.
// Text fields are uncontrolled (defaultValue), as on the app page: controlled ones lose keystrokes.
function DraftView({ view, onLogged }) {
  const d = view.draft;
  const options = (view.suppliers ?? []).map((s) => ({ label: s.openChange ? `${s.name} (open change ${s.openChange})` : s.name, value: s.id }));
  const [supplier, setSupplier] = useState(options.find((o) => o.value === d.vendorId) ?? null);
  const [iban, setIban] = useState(d.newIban ?? '');
  const [email, setEmail] = useState(d.senderEmail ?? '');
  const [phone, setPhone] = useState(d.phoneInRequest ?? '');
  const [message, setMessage] = useState(d.message ?? '');
  const [vop, setVop] = useState(VOP[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(undefined);
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await invoke('reportFromIssue', { form: { vendorId: supplier?.value, newIban: iban, senderEmail: email, message, phoneInRequest: phone, vopResult: vop?.value } });
      if (r.ok) onLogged(r.view); else setError(r.message);
    } catch (e) { setError(failed(e)); } finally { setBusy(false); }
  };
  return (
    <Stack space="space.100">
      <SectionMessage appearance="information" title="Is this a request to change a supplier's bank details?">
        <Text>This ticket gives {d.otherIbans ? 'accounts' : 'an account'} not on file. If a supplier asks to be paid there, log it: the supplier goes on hold at once, and other people verify the change on this ticket.</Text>
      </SectionMessage>
      <Text><Strong>Filled in from the ticket: check every field.</Strong></Text>
      <Label labelFor="tk-supplier">Supplier</Label>
      <Select inputId="tk-supplier" options={options} value={supplier} onChange={setSupplier} placeholder="Pick the supplier" />
      {d.supplierWhy && <Text size="small" color="color.text.subtle">{d.supplierWhy}</Text>}
      <Label labelFor="tk-iban">New IBAN in the request</Label>
      <Textfield id="tk-iban" defaultValue={iban} onChange={(e) => setIban(e.target.value)} />
      {d.otherIbans && <Text>This ticket gives {d.otherIbans.length} accounts that are not on file: {d.otherIbans.join(', ')}. None is guessed: copy here the one the supplier asks to be paid to.</Text>}
      {/* Next to the account it checks (design review, 13-dec): before, it was the last field. */}
      <Label labelFor="tk-vop">Your bank's name check for this account (Verification of Payee, optional)</Label>
      <Select inputId="tk-vop" options={VOP} value={vop} onChange={setVop} />
      <Label labelFor="tk-email">Sent from (email address)</Label>
      <Textfield id="tk-email" defaultValue={email} onChange={(e) => setEmail(e.target.value)} placeholder="The address the email came from" />
      {d.senderWhy && <Text size="small" color="color.text.subtle">{d.senderWhy}</Text>}
      <Label labelFor="tk-phone">Phone number in the request (optional)</Label>
      <Textfield id="tk-phone" defaultValue={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Never used for the call-back" />
      <Label labelFor="tk-message">Text of the request</Label>
      <TextArea id="tk-message" defaultValue={message} onChange={(e) => setMessage(e.target.value)} minimumRows={3} />
      {error && <SectionMessage appearance="error" title="Not logged"><Text>{error}</Text></SectionMessage>}
      <Box><Button appearance="primary" isDisabled={busy || !supplier || !iban.trim() || !email.trim() || !message.trim()} onClick={submit}>{busy ? 'Logging…' : 'Log it and hold the supplier'}</Button></Box>
    </Stack>
  );
}

// One line per payment, not a five-column table: the issue sidebar is too narrow for one (execution
// review, 12-dec: amounts and accounts broke over three lines and "Why" was cut off on the right).
const nb = (s) => String(s).replace(/ /g, '\u00a0');

function RunView({ view }) {
  const blocked = view.rows.filter((r) => r.decision !== 'PAY').length;
  return (
    <Stack space="space.200">
      {view.note && <SectionMessage appearance="warning" title="Made before the gate kept its own copy"><Text>{view.note}</Text></SectionMessage>}
      <SectionMessage appearance={view.ok ? 'success' : 'error'} title={view.ok ? 'This payment run can be released' : blocked === 0 ? 'Release blocked: make this run again from the payment file' : `Release blocked: ${blocked} of ${view.rows.length} lines are not payable`}>
        <Text>Jira runs this same check (a workflow validator) when someone moves the run to Done, so a blocked run cannot be closed by mistake.</Text>
      </SectionMessage>
      {view.rows.map((r, i) => (
        <Stack key={`row-${i}`} space="space.050">
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Lozenge appearance={DECISION[r.decision]}>{r.decision}</Lozenge>
            <Text><Strong>{r.line ? `Line ${r.line}: ` : ''}{r.supplier}</Strong>{r.named ? ` (the file says "${r.named}")` : ''}</Text>
          </Inline>
          <Text>{nb(r.currency ? `${money(r.amount)} ${r.currency}` : money(r.amount))} to {nb(r.account)}</Text>
          <Text>{r.reason} <Rule rule={r.rule} url={r.ruleUrl} /></Text>
        </Stack>
      ))}
    </Stack>
  );
}

// The Rovo agent explains the same decision in words (it calls the same can-pay action). Only where Rovo is on.
const AskRovo = ({ prompt }) => {
  const [on, setOn] = useState(false);
  useEffect(() => { Promise.resolve().then(() => rovo.isEnabled()).then((x) => setOn(x === true)).catch(() => setOn(false)); }, []);
  if (!on) return null;
  const ask = () => rovo.open({ type: 'forge', agentName: 'Payment Gate', agentKey: 'payment-gate-agent', prompt }).catch(() => setOn(false));
  return <Box><Button appearance="subtle" onClick={ask}>Ask the Payment Gate agent in Rovo</Button></Box>;
};

const App = () => {
  const [view, setView] = useState(undefined);
  const [actingAs, setActingAs] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(undefined);

  useEffect(() => {
    setMessage(undefined); // a warning about the previous persona no longer applies
    invoke('getView', { actingAs }).then(setView).catch((e) => setMessage(`The app did not answer (${why(e)}). Reload the issue to try again.`));
  }, [actingAs]);

  // The supplier's context, once the gate's view is on screen: it never delays or changes that view.
  const [context, setContext] = useState(undefined);
  const isChange = view?.kind === 'change';
  // Read again after a step (the newest history line changes), so "did the call-back" shows at once.
  const lastStep = isChange ? JSON.stringify(view.model.history[0] ?? null) : '';
  useEffect(() => {
    if (!isChange) return;
    invoke('getContext', {}).then(setContext).catch(() => setContext({ kind: 'failed' }));
  }, [isChange, lastStep]);
  // "Allow access": the resolver passes Forge's consent request on, so Forge can ask the person once.
  const askConsent = () => invoke('getContext', { ask: true }).then(setContext).catch(() => undefined);

  const onStep = async (step) => {
    setBusy(true);
    try {
      const r = await invoke('recordStep', { step, actingAs });
      if (r.view) setView(r.view);
      setMessage(r.ok ? undefined : r.message);
    } catch (e) {
      setMessage(failed(e));
    } finally {
      setBusy(false);
    }
  };

  if (view === undefined) return message ? <Text>{message}</Text> : <Spinner label="Loading the payment gate" />;
  return (
    <Stack space="space.200">
      {message && <SectionMessage appearance="warning"><Text>{message}</Text></SectionMessage>}
      {view.kind === 'change' && <ChangeView view={view} onStep={onStep} busy={busy} actingAs={actingAs} setActingAs={setActingAs} context={context} onAsk={askConsent} />}
      {view.kind === 'run' && <RunView view={view} />}
      {view.kind === 'change' && <AskRovo prompt={`Can we pay supplier ${view.vendorId} now? If not, what is still missing?`} />}
      {view.kind === 'run' && <AskRovo prompt="Which suppliers are on hold right now, and what is still missing for each?" />}
      {view.kind === 'none' && view.draft && <DraftView view={view} onLogged={(v) => { setMessage(undefined); setView(v); }} />}
      {view.kind === 'none' && view.bankExport && <SectionMessage appearance="information" title="Bank export"><Text>{view.bankExport}</Text></SectionMessage>}
      {view.kind === 'none' && !view.draft && !view.bankExport && (view.note
        ? <SectionMessage appearance="warning" title="Not checked on this issue"><Text>{view.note}</Text></SectionMessage>
        : view.badIban ? <SectionMessage appearance="warning" title="Not a valid IBAN"><Text>{view.badIban}</Text></SectionMessage>
        : <Text>This issue is not a bank-detail change or a payment run, so the payment gate has nothing to check here. If a supplier asks in this ticket to be paid to a new account, put the new IBAN in the description and open this panel again: it fills in the request for you.</Text>)}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
