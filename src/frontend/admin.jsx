// Global page "Payment gate": what is on hold, a form to report a bank-detail change, a payment file
// checked before it goes to the bank, the supplier import from the ERP, and the judge's "Set up demo".
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, DynamicTable, FilePicker, Heading, Inline, Label, Link, Lozenge, SectionMessage, Select, Spinner, Stack,
  Tab, TabList, TabPanel, Tabs, Text, TextArea, Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const LOZENGE = { PAY: 'success', HOLD: 'moved', BLOCK: 'removed', ESCALATE: 'inprogress' };
const money = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const VOP = [
  { label: 'Not checked / not available', value: 'not_available' },
  { label: 'Match: the account holder is the supplier', value: 'match' },
  { label: 'Close match', value: 'close_match' },
  { label: 'No match', value: 'no_match' },
];

const Held = ({ data }) => {
  const head = { cells: [{ key: 'v', content: 'Supplier' }, { key: 'i', content: 'Request' }, { key: 'r', content: 'Risk' }] };
  const rows = (data?.held ?? []).map((h) => ({
    key: h.vendorId,
    cells: [{ key: 'v', content: h.supplier }, { key: 'i', content: <Link href={`/browse/${h.issueKey}`}>{h.issueKey}</Link> }, { key: 'r', content: <Lozenge appearance={h.risk === 'elevated' ? 'removed' : 'moved'}>{h.risk}</Lozenge> }],
  }));
  if (data === undefined) return <Spinner label="Loading" />;
  if (data.error) return <SectionMessage appearance="error" title="Could not load the suppliers on hold"><Text>{data.error}</Text></SectionMessage>;
  return rows.length ? <DynamicTable head={head} rows={rows} /> : <Text>No supplier is on hold. New here? Open the "Demo" tab and press "Set up demo", or import your suppliers.</Text>;
};

const ReportChange = ({ onDone, version }) => {
  const [suppliers, setSuppliers] = useState(undefined);
  const [supplier, setSupplier] = useState(null);
  const [iban, setIban] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [phone, setPhone] = useState('');
  const [vop, setVop] = useState(VOP[0]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(undefined);
  // Text inputs are uncontrolled: a controlled UI Kit field loses keystrokes when typing fast
  // (each one is a round trip). formKey remounts them empty after a request is logged.
  const [formKey, setFormKey] = useState(0);
  const loadSuppliers = () => invoke('listSuppliers').then(setSuppliers).catch(() => setSuppliers([]));
  useEffect(() => { loadSuppliers(); }, [version]); // again after "Set up demo" or an import

  const submit = async () => {
    setBusy(true);
    try {
      const r = await invoke('reportChange', { form: { vendorId: supplier?.value, newIban: iban, senderEmail: email, message, phoneInRequest: phone, vopResult: vop?.value } });
      setResult(r);
      if (r.ok) { setIban(''); setEmail(''); setMessage(''); setPhone(''); setSupplier(null); setVop(VOP[0]); setFormKey((k) => k + 1); onDone(); }
    } catch (e) { setResult({ ok: false, message: String(e) }); } finally { setBusy(false); }
  };

  const options = (suppliers ?? []).map((s) => ({ label: s.openChange ? `${s.name} (open change ${s.openChange})` : s.name, value: s.id }));
  return (
    <Stack space="space.150">
      <Text>When a supplier asks to change its bank account (an email, a letter, a call), log it here before anyone touches the supplier record. The supplier goes on hold at once and the issue shows what is suspicious and who must verify it. You will be the requester, so you cannot also do the call-back or approve it.</Text>
      {suppliers === undefined ? <Spinner label="Loading suppliers" /> : !options.length
        ? <Text>No suppliers yet: import them from your ERP or press "Set up demo".</Text>
        : (
          <Stack space="space.100" key={`form-${formKey}`}>
            <Label labelFor="rc-supplier">Supplier</Label>
            <Select inputId="rc-supplier" options={options} value={supplier} onChange={setSupplier} placeholder="Pick the supplier" />
            <Label labelFor="rc-iban">New IBAN in the request</Label>
            <Textfield id="rc-iban" onChange={(e) => setIban(e.target.value)} placeholder="DE89 3704 0044 0532 0130 00" />
            <Label labelFor="rc-email">Sent from (email address)</Label>
            <Textfield id="rc-email" onChange={(e) => setEmail(e.target.value)} placeholder="accounts@supplier.com" />
            <Label labelFor="rc-message">Text of the request</Label>
            <TextArea id="rc-message" onChange={(e) => setMessage(e.target.value)} placeholder="Paste the email or letter" />
            <Label labelFor="rc-phone">Phone number in the request (optional)</Label>
            <Textfield id="rc-phone" onChange={(e) => setPhone(e.target.value)} placeholder="Never used for the call-back" />
            <Label labelFor="rc-vop">Verification of Payee result from your bank (optional)</Label>
            <Select inputId="rc-vop" options={VOP} value={vop} onChange={setVop} />
            <Box><Button appearance="primary" isDisabled={busy || !supplier || !iban.trim() || !email.trim() || !message.trim()} onClick={submit}>{busy ? 'Logging…' : 'Log the request and hold the supplier'}</Button></Box>
          </Stack>
        )}
      {result && (result.ok
        ? (
          <SectionMessage appearance="warning" title={`${result.supplier} is ON HOLD (${result.risk})`}>
            <Text>Issue <Link href={`/browse/${result.issueKey}`}>{result.issueKey}</Link> created. Payments to this supplier are frozen until the steps below are done by different people.</Text>
            {result.signals.map((s, i) => <Text key={`s${i}`}>• {s}</Text>)}
            {result.missing.map((m, i) => <Text key={`m${i}`}>Still missing: {m}</Text>)}
          </SectionMessage>
        )
        : <SectionMessage appearance="error" title="Not logged"><Text>{result.message}</Text></SectionMessage>)}
    </Stack>
  );
};

const PaymentFile = () => {
  const [text, setText] = useState('');
  const [textKey, setTextKey] = useState(0); // remounts the uncontrolled text box with a sample
  const [fileName, setFileName] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState(undefined);
  const [run, setRun] = useState(undefined);

  const sample = async (format) => {
    setText(await invoke('samplePaymentFile', { format }));
    setTextKey((k) => k + 1);
    setFileName(undefined); setCheck(undefined); setRun(undefined);
  };
  const onFile = (files) => {
    const f = files?.[0];
    if (!f) return;
    setText(f.data); setFileName(f.name); setCheck(undefined); setRun(undefined);
  };
  const onEdit = (value) => { setText(value); setCheck(undefined); setRun(undefined); };
  const pasteInstead = () => { setText(''); setTextKey((k) => k + 1); setFileName(undefined); setCheck(undefined); setRun(undefined); };
  const doCheck = async () => {
    setBusy(true); setRun(undefined);
    try { setCheck(await invoke('checkPaymentFile', { text })); } catch (e) { setCheck({ error: String(e) }); } finally { setBusy(false); }
  };
  const doRun = async () => {
    setBusy(true);
    try { setRun(await invoke('runFromFile', { text })); } catch (e) { setRun({ ok: false, message: String(e) }); } finally { setBusy(false); }
  };

  const head = { cells: ['Line', 'Supplier', 'Amount', 'Account', 'Gate', 'Why'].map((c) => ({ key: c, content: c })) };
  const rows = (check?.rows ?? []).map((r, i) => ({
    key: `r${i}`,
    cells: [
      { key: 'Line', content: String(r.line ?? i + 1) },
      { key: 'Supplier', content: r.supplier },
      { key: 'Amount', content: r.currency ? `${money(r.amount)} ${r.currency}` : money(r.amount) },
      { key: 'Account', content: r.account },
      { key: 'Gate', content: <Lozenge appearance={LOZENGE[r.decision] ?? 'default'}>{r.decision}</Lozenge> },
      { key: 'Why', content: <Text>{r.reason}{r.ruleUrl ? <> <Link href={r.ruleUrl} openNewTab>(policy {String(r.rule).replace(/^.*(§\d+\.\d+)$/, '$1')})</Link></> : ''}</Text> },
    ],
  }));
  return (
    <Stack space="space.150">
      <Text>Before the payment file goes to the bank, the gate checks every line: is it the supplier's verified account, is the supplier on hold, does any supplier have this account at all? Paste the file or choose it. CSV (supplier id optional, iban, amount, currency) or the SEPA credit transfer file your ERP sends to the bank (pain.001 XML). Lines without a supplier id are matched by their IBAN.</Text>
      <Inline space="space.100">
        <Button onClick={() => sample('pain.001')}>Load a sample SEPA file</Button>
        <Button onClick={() => sample('csv')}>Load a sample CSV</Button>
      </Inline>
      <FilePicker label="Payment file" description="CSV or pain.001 XML" onChange={onFile} />
      {fileName
        ? <Inline space="space.100" alignBlock="center"><Text>File chosen: {fileName}</Text><Button appearance="subtle" onClick={pasteInstead}>Paste a file instead</Button></Inline>
        : <TextArea key={`file-${textKey}`} label="Payment file" placeholder="name;iban;amount;currency" defaultValue={text} minimumRows={6} onChange={(e) => onEdit(e.target.value)} />}
      <Box><Button appearance="primary" isDisabled={busy || !text.trim()} onClick={doCheck}>{busy ? 'Checking…' : 'Check the file'}</Button></Box>
      {check?.error && <SectionMessage appearance="error"><Text>{check.error}</Text></SectionMessage>}
      {check && !check.error && (
        <Stack space="space.100">
          <SectionMessage appearance={check.ok ? 'success' : 'warning'} title={check.ok ? 'Every line can be paid' : `Do not send this file as it is: ${check.summary.HOLD} on hold, ${check.summary.BLOCK} blocked${check.rejected.length ? `, ${check.rejected.length} unreadable` : ''}`}>
            <Text>{check.format === 'csv' ? 'CSV file' : 'SEPA pain.001 file'}: {check.rows.length} payment(s) checked, {check.summary.PAY} can be paid.</Text>
            {check.rejected.map((r) => <Text key={`x${r.line}`}>Line {r.line}: {r.reason}</Text>)}
          </SectionMessage>
          {rows.length > 0 && <DynamicTable head={head} rows={rows} />}
          {check.clean && (
            <SectionMessage appearance="success" title={`The file for the bank: only the ${check.clean.payments} payment(s) that can be paid`}>
              <Text>The same file without the lines that must wait{check.format === 'pain.001' ? ', with its totals (NbOfTxs, CtrlSum) updated' : ''}. Select it all in the box below (Ctrl+A), copy it into a new {check.format === 'csv' ? '.csv' : '.xml'} file and send that file to the bank instead of the original. The other lines go once a person clears them.</Text>
            </SectionMessage>
          )}
          {check.clean && (
            <Stack space="space.050">
              <Label labelFor="clean-file">File for the bank (PAY lines only)</Label>
              <TextArea id="clean-file" isReadOnly isMonospaced value={check.clean.text} minimumRows={6} maxHeight="16rem" />
            </Stack>
          )}
          {rows.length > 0 && !check.rejected.length && (
            <Box><Button isDisabled={busy || run?.ok} onClick={doRun}>Create the payment run in Jira</Button></Box>
          )}
        </Stack>
      )}
      {run && (run.ok
        ? <SectionMessage appearance="information" title={`Payment run ${run.issueKey} created`}><Text>Open <Link href={`/browse/${run.issueKey}`}>{run.issueKey}</Link>: Jira will not let it move to Done while any line is not PAY.</Text></SectionMessage>
        : <SectionMessage appearance="error" title="Not created"><Text>{run.message}</Text></SectionMessage>)}
    </Stack>
  );
};

// Only a Jira admin can import suppliers or set up the demo. The server checks it on every call; this only explains it.
const AdminOnly = ({ what }) => (
  <SectionMessage appearance="information" title="Jira admins only">
    <Text>Only a Jira admin can {what}, because it changes what the payment gate trusts. Ask a Jira admin to do it.</Text>
  </SectionMessage>
);

const ImportSuppliers = ({ onDone, admin }) => {
  const [csv, setCsv] = useState('');
  const [csvKey, setCsvKey] = useState(0); // remounts the uncontrolled text box with the example
  const [busy, setBusy] = useState(false);
  const [imported, setImported] = useState(undefined);
  const example = async () => {
    try { setCsv(await invoke('sampleSupplierCsv')); }
    catch (e) { setImported({ error: String(e) }); return; }
    setCsvKey((k) => k + 1);
    setImported(undefined);
  };
  const runImport = async () => {
    setBusy(true);
    try { setImported(await invoke('importSuppliers', { csv })); onDone(); }
    catch (e) { setImported({ error: String(e) }); }
    finally { setBusy(false); }
  };
  return (
    <Stack space="space.150">
      <Text>Columns: supplier id, name, country, email, iban, phone (SAP and Spanish header names work too). New suppliers are created. For a supplier you already have, only the name can change: a different bank account, phone or email domain is never applied from a file. It must go through a verified bank-detail change.</Text>
      <Box><Button isDisabled={busy} onClick={example}>Load an example</Button></Box>
      <Label labelFor="imp-csv">CSV</Label>
      <TextArea id="imp-csv" key={`csv-${csvKey}`} placeholder="id;name;country;email;iban;phone" defaultValue={csv} onChange={(e) => setCsv(e.target.value)} />
      {admin === false && <AdminOnly what="import suppliers" />}
      <Box><Button isDisabled={busy || !csv.trim() || admin === false} onClick={runImport}>Import suppliers</Button></Box>
      {imported && (imported.error || imported.ok === false
        ? <SectionMessage appearance="error"><Text>{imported.error ?? imported.message}</Text></SectionMessage>
        : <SectionMessage appearance={imported.needsVerifiedChange.length || imported.rejected.length ? 'warning' : 'success'} title={`Created ${imported.created.length}, renamed ${imported.renamed.length}, unchanged ${imported.unchanged}`}>
            {imported.needsVerifiedChange.map((n) => <Text key={n.id}>{n.id}: the file has a different {n.fields.join(', ')}. Not applied: report it as a bank-detail change instead.</Text>)}
            {imported.rejected.map((r) => <Text key={r.line}>Line {r.line}: {r.reason}</Text>)}
            {imported.created.length > 0 && <Text>Now try the gate on it. In a payment file (tab Check a payment file), its IBAN gets PAY. If you report a bank-detail change for it, it goes on hold at once and, as for a real supplier, other people must verify it: with one account it stays on hold, because the Demo personas only act on the five demo suppliers.</Text>}
          </SectionMessage>)}
    </Stack>
  );
};

const App = () => {
  const [data, setData] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(undefined);

  // true, false, or undefined while Jira has not answered (the first time, Forge asks for "Allow access" on the first click).
  const [admin, setAdmin] = useState(undefined);
  useEffect(() => { invoke('whoAmI').then((r) => setAdmin(r.admin)).catch(() => setAdmin(undefined)); }, []);

  const [version, setVersion] = useState(0); // tells the form to reload its supplier list
  const load = () => {
    setVersion((n) => n + 1);
    return invoke('listHeld').then(setData).catch((e) => setData({ held: [], error: String(e) }));
  };
  useEffect(() => { load(); }, []);

  const setup = async () => {
    setBusy(true);
    try {
      setResult(await invoke('setupDemo'));
      // The trigger puts the new requests on hold a few seconds after Jira creates them.
      setTimeout(load, 4000);
    } catch (e) {
      setResult({ ok: false, message: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack space="space.200">
      <Text>A bank-detail change puts the supplier on hold, with its warning signs, until the right, separate people verify it. Check every line of a payment file here before it goes to the bank. People and AI agents ask the same gate before they pay.</Text>
      <Tabs id="payment-gate-tabs">
        <TabList>
          <Tab>On hold</Tab>
          <Tab>Report a bank-detail change</Tab>
          <Tab>Check a payment file</Tab>
          <Tab>Import suppliers</Tab>
          <Tab>Demo</Tab>
        </TabList>
        <TabPanel><Box paddingBlock="space.200"><Held data={data} /></Box></TabPanel>
        <TabPanel><Box paddingBlock="space.200"><ReportChange onDone={load} version={version} /></Box></TabPanel>
        <TabPanel><Box paddingBlock="space.200"><PaymentFile /></Box></TabPanel>
        <TabPanel><Box paddingBlock="space.200"><ImportSuppliers onDone={load} admin={admin} /></Box></TabPanel>
        <TabPanel>
          <Box paddingBlock="space.200">
            <Stack space="space.150">
              <Heading size="small">Try it with invented data</Heading>
              <Text>Creates 5 invented suppliers and their payments, 3 bank-detail change requests (two frauds, one routine change) and a payment run, as Jira issues. Running it again resets the demo. Then try the other tabs on these suppliers.</Text>
              {admin === false && <AdminOnly what="set up the demo" />}
              <Box><Button appearance="primary" isDisabled={busy || admin === false} onClick={setup}>{busy ? 'Setting up…' : 'Set up demo'}</Button></Box>
              {result && (
                <SectionMessage appearance={result.ok ? 'success' : 'warning'} title={result.ok ? `Demo ready in project ${result.project}` : 'Not done'}>
                  <Text>{result.ok ? `Created: ${result.created.join(', ') || 'none'}. Reset: ${result.reapplied.join(', ') || 'none'}.` : result.message}</Text>
                  {result.ok && result.policy?.ok && <Text>The policy is in Confluence: <Link href={result.policy.url} openNewTab>AP-POL-07 Supplier bank detail changes</Link>{result.policy.space ? ` (space ${result.policy.space})` : ''}. Every warning, hold and answer links to its section there.</Text>}
                  {result.ok && result.policy && !result.policy.ok && <Text>Policy page in Confluence: not written. {result.policy.message} The gate works the same; its rule numbers just have no links.</Text>}
                </SectionMessage>
              )}
            </Stack>
          </Box>
        </TabPanel>
      </Tabs>
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
