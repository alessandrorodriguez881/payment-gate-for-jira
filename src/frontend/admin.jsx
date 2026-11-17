// Global page "Payment gate": what is on hold right now, and the judge's "Set up demo" button.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Box, Button, DynamicTable, Heading, Link, Lozenge, SectionMessage, Spinner, Stack, Text, TextArea } from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const [data, setData] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(undefined);
  const [csv, setCsv] = useState('');
  const [imported, setImported] = useState(undefined);

  const load = () => invoke('listHeld').then(setData).catch((e) => setResult({ ok: false, message: String(e) }));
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

  const runImport = async () => {
    setBusy(true);
    try { setImported(await invoke('importSuppliers', { csv })); load(); }
    catch (e) { setImported({ error: String(e) }); }
    finally { setBusy(false); }
  };

  const head = { cells: [{ key: 'v', content: 'Supplier' }, { key: 'i', content: 'Request' }, { key: 'r', content: 'Risk' }] };
  const rows = (data?.held ?? []).map((h) => ({
    key: h.vendorId,
    cells: [{ key: 'v', content: h.supplier }, { key: 'i', content: <Link href={`/browse/${h.issueKey}`}>{h.issueKey}</Link> },{ key: 'r', content: <Lozenge appearance={h.risk === 'elevated' ? 'removed' : 'moved'}>{h.risk}</Lozenge> }],
  }));

  return (
    <Stack space="space.200">
      <Text>Every supplier payment, prepared by a person or by an AI agent, asks the same gate first. A bank-detail change puts the supplier on hold until the right, separate people verify it.</Text>
      <Heading size="small">Suppliers on hold</Heading>
      {data === undefined ? <Spinner label="Loading" /> : rows.length ? <DynamicTable head={head} rows={rows} /> : <Text>No supplier is on hold.</Text>}
      <Heading size="small">Demo</Heading>
      <Text>Creates 5 invented suppliers and their payments, 3 bank-detail change requests (two frauds, one routine change) and a payment run, as Jira issues. Running it again resets the demo.</Text>
      <Box><Button appearance="primary" isDisabled={busy} onClick={setup}>{busy ? 'Setting up…' : 'Set up demo'}</Button></Box>
      <Heading size="small">Import suppliers from your ERP (CSV)</Heading>
      <Text>Columns: supplier id, name, country, email, iban, phone (SAP and Spanish header names work too). New suppliers are created. For a supplier you already have, only the name can change: a different bank account, phone or email domain is never applied from a file. It must go through a verified bank-detail change.</Text>
      <TextArea label="CSV" placeholder="id;name;country;email;iban;phone" value={csv} onChange={(e) => setCsv(e.target.value)} />
      <Box><Button isDisabled={busy || !csv.trim()} onClick={runImport}>Import suppliers</Button></Box>
      {imported && (imported.error
        ? <SectionMessage appearance="error"><Text>{imported.error}</Text></SectionMessage>
        : <SectionMessage appearance={imported.needsVerifiedChange.length || imported.rejected.length ? 'warning' : 'success'} title={`Created ${imported.created.length}, renamed ${imported.renamed.length}, unchanged ${imported.unchanged}`}>
            {imported.needsVerifiedChange.map((n) => <Text key={n.id}>{n.id}: the file has a different {n.fields.join(', ')}. Not applied: open a bank-detail change request instead.</Text>)}
            {imported.rejected.map((r) => <Text key={r.line}>Line {r.line}: {r.reason}</Text>)}
          </SectionMessage>)}
      {result && (
        <SectionMessage appearance={result.ok ? 'success' : 'warning'} title={result.ok ? `Demo ready in project ${result.project}` : 'Not done'}>
          <Text>{result.ok ? `Created: ${result.created.join(', ') || 'none'}. Reset: ${result.reapplied.join(', ') || 'none'}.` : result.message}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
