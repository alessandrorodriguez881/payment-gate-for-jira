// Issue panel (UI Kit). It only renders what the resolver returns; every rule lives in the backend.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, DynamicTable, Heading, Inline, Link, Lozenge, SectionMessage, Select, Spinner, Stack, Strong, Text, User, xcss,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

const TONE = { danger: 'error', warning: 'warning', success: 'success', neutral: 'information' };
const SEVERITY = { high: 'removed', medium: 'moved', low: 'default' };
const DECISION = { PAY: 'success', HOLD: 'moved', BLOCK: 'removed', ESCALATE: 'inprogress' };
// Lozenges keep their width next to long text (on the site they were cut to "wa...").
const tag = xcss({ flexShrink: 0 });
const card = xcss({ padding: 'space.100', borderRadius: 'border.radius', backgroundColor: 'color.background.neutral.subtle' });

const money = (n) => Number(n).toLocaleString('en-US');
// "AP-POL-07 Supplier bank detail changes §3.2" → "§3.2"; linked to its section of the Confluence policy page when there is one.
const Rule = ({ rule, url }) => {
  const short = `policy ${String(rule).replace(/^.*(§\d+\.\d+)$/, '$1')}`;
  return url ? <Link href={url} openNewTab>({short})</Link> : <Strong>({short})</Strong>;
};

// A real account by its name and avatar (UI Kit User, inline inside Text); a demo persona by its role.
const Who = ({ who, raw }) => (who?.accountId ? <User accountId={who.accountId} /> : <Strong>{who?.name ?? raw}</Strong>);

function ChangeView({ view, onStep, busy, actingAs, setActingAs }) {
  const m = view.model;
  const options = [{ label: 'You (your real account)', value: '' }, ...view.personas.map((p) => ({ label: p.label, value: p.id }))];
  return (
    <Stack space="space.200">
      <SectionMessage title={m.headline.title} appearance={TONE[m.headline.tone]}>
        <Text>{m.headline.subtitle}</Text>
      </SectionMessage>

      {view.demo && (
        <Box xcss={card}>
          <Stack space="space.050">
            <Text><Strong>Demo personas.</Strong> Invented roles, so one account can show separation of duties. Real suppliers ignore this.</Text>
            <Select
              inputId="acting-as"
              options={options}
              value={options.find((o) => o.value === (actingAs ?? '')) ?? options[0]}
              onChange={(o) => setActingAs(o?.value || undefined)}
            />
          </Stack>
        </Box>
      )}

      {m.signals.length > 0 && (
        <Stack space="space.100">
          <Heading size="small">Why it is on hold</Heading>
          {m.signals.map((s, i) => (
            <Inline key={i} space="space.100" alignBlock="start">
              <Box xcss={tag}><Lozenge appearance={SEVERITY[s.severity]}>{s.severity}</Lozenge></Box>
              <Text>{s.text} <Rule rule={s.rule} url={s.ruleUrl} /></Text>
            </Inline>
          ))}
        </Stack>
      )}

      {m.steps.length > 0 && (
        <Stack space="space.100">
          <Heading size="small">Verification steps</Heading>
          {m.steps.map((s, i) => (
            <Inline key={i} space="space.100" alignBlock="start">
              <Box xcss={tag}><Lozenge appearance={s.done ? 'success' : s.youCan ? 'inprogress' : 'default'}>{s.done ? 'done' : s.youCan ? 'you can' : 'waiting'}</Lozenge></Box>
              <Text>{s.label}{s.by ? <> · by <Who who={s.byWho} raw={s.by} /></> : ''}{!s.done && s.whyNot ? ` · ${s.whyNot}` : ''}</Text>
            </Inline>
          ))}
          {m.phoneOnFile && <Text>Phone on file for the call-back: <Strong>{m.phoneOnFile}</Strong>. Never use a number from the request.</Text>}
        </Stack>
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

      {m.history.length > 0 && (
        <Stack space="space.050">
          <Heading size="small">History</Heading>
          {m.history.map((h, i) => <Text key={i}>{h.at.slice(0, 16).replace('T', ' ')} UTC · {h.event} · <Who who={h.who} raw={h.by} /></Text>)}
        </Stack>
      )}
    </Stack>
  );
}

function RunView({ view }) {
  const head = { cells: [{ key: 's', content: 'Supplier' }, { key: 'a', content: 'Amount' }, { key: 'c', content: 'Account' }, { key: 'd', content: 'Gate' }, { key: 'r', content: 'Why' }] };
  const rows = view.rows.map((r, i) => ({
    key: `row-${i}`,
    cells: [
      { key: 's', content: r.supplier }, { key: 'a', content: r.currency ? `${money(r.amount)} ${r.currency}` : money(r.amount) }, { key: 'c', content: r.account },
      { key: 'd', content: <Lozenge appearance={DECISION[r.decision]}>{r.decision}</Lozenge> }, { key: 'r', content: <Text>{r.reason} <Rule rule={r.rule} url={r.ruleUrl} /></Text> },
    ],
  }));
  const blocked = view.rows.filter((r) => r.decision !== 'PAY').length;
  return (
    <Stack space="space.200">
      {view.note && <SectionMessage appearance="warning" title="Made before the gate kept its own copy"><Text>{view.note}</Text></SectionMessage>}
      <SectionMessage appearance={view.ok ? 'success' : 'error'} title={view.ok ? 'This payment run can be released' : blocked === 0 ? 'Release blocked: make this run again from the payment file' : `Release blocked: ${blocked} of ${view.rows.length} lines are not payable`}>
        <Text>Jira runs this same check (a workflow validator) when someone moves the run to Done, so a blocked run cannot be closed by mistake.</Text>
      </SectionMessage>
      <DynamicTable head={head} rows={rows} />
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
    invoke('getView', { actingAs }).then(setView).catch((e) => setMessage(String(e)));
  }, [actingAs]);

  const onStep = async (step) => {
    setBusy(true);
    try {
      const r = await invoke('recordStep', { step, actingAs });
      if (r.view) setView(r.view);
      setMessage(r.ok ? undefined : r.message);
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  };

  if (view === undefined) return message ? <Text>{message}</Text> : <Spinner label="Loading the payment gate" />;
  return (
    <Stack space="space.200">
      {message && <SectionMessage appearance="warning"><Text>{message}</Text></SectionMessage>}
      {view.kind === 'change' && <ChangeView view={view} onStep={onStep} busy={busy} actingAs={actingAs} setActingAs={setActingAs} />}
      {view.kind === 'run' && <RunView view={view} />}
      {view.kind === 'change' && <AskRovo prompt={`Can we pay supplier ${view.vendorId} now? If not, what is still missing?`} />}
      {view.kind === 'run' && <AskRovo prompt="Which suppliers are on hold right now, and what is still missing for each?" />}
      {view.kind === 'none' && (view.note
        ? <SectionMessage appearance="warning" title="Not checked on this issue"><Text>{view.note}</Text></SectionMessage>
        : <Text>This issue is not a bank-detail change or a payment run, so the payment gate has nothing to check here.</Text>)}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
