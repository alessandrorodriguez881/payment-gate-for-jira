// Global page "Payment gate": what is on hold right now, and the judge's "Set up demo" button.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Button, DynamicTable, Heading, Lozenge, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const [data, setData] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(undefined);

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

  const head = { cells: [{ key: 'v', content: 'Supplier' }, { key: 'i', content: 'Request' }, { key: 'r', content: 'Risk' }] };
  const rows = (data?.held ?? []).map((h) => ({
    key: h.vendorId,
    cells: [{ key: 'v', content: h.supplier }, { key: 'i', content: h.issueKey }, { key: 'r', content: <Lozenge appearance={h.risk === 'elevated' ? 'removed' : 'moved'}>{h.risk}</Lozenge> }],
  }));

  return (
    <Stack space="space.200">
      <Heading size="medium">Payment gate</Heading>
      <Text>Every supplier payment, prepared by a person or by an AI agent, asks the same gate first. A bank-detail change puts the supplier on hold until the right, separate people verify it.</Text>
      <Heading size="small">Suppliers on hold</Heading>
      {data === undefined ? <Spinner label="Loading" /> : rows.length ? <DynamicTable head={head} rows={rows} /> : <Text>No supplier is on hold.</Text>}
      <Heading size="small">Demo</Heading>
      <Text>Creates 5 invented suppliers, their payments and one Jira issue per sample request (plus a payment run). Running it again resets the demo.</Text>
      <Button appearance="primary" isDisabled={busy} onClick={setup}>{busy ? 'Setting up…' : 'Set up demo'}</Button>
      {result && (
        <SectionMessage appearance={result.ok ? 'success' : 'warning'} title={result.ok ? `Demo ready in project ${result.project}` : 'Not done'}>
          <Text>{result.ok ? `Created: ${result.created.join(', ') || 'none'}. Reset: ${result.reapplied.join(', ') || 'none'}.` : result.message}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
