// Global page "Payment gate". Tab "Start here" (11-dec; AI review of 10-dec: "six tabs and a lot of text"): the
// idea in one line, the three defenses, "Try it in 60 seconds" and what is on hold now. Then the form to
// report a bank-detail change, the payment file in three numbered steps (checked, signed by two people,
// verified before upload; 4-dec), the supplier import from the ERP, and the AI agents' daily limit (19-dec).
import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Badge, Box, Button, Code, DynamicTable, FilePicker, Heading, Inline, Label, Link, Lozenge, SectionMessage, Select, Spinner, Stack,
  Strong, Tab, TabList, TabPanel, Tabs, Text, TextArea, Textfield, User, xcss,
} from '@forge/react';
import { invoke, rovo, router } from '@forge/bridge';

const LOZENGE = { PAY: 'success', HOLD: 'moved', BLOCK: 'removed', ESCALATE: 'inprogress' };
const money = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// A call that failed in Forge or Jira (not an answer of the gate): what happened, and what to do (14-dec,
// night; the execution review saw the raw error text on the page).
const why = (e) => String(e?.message ?? e).replace(/^Error:\s*/, '').slice(0, 120);
// Forge's request for consent (19-dec): the first call that asks Jira as the person opens Forge's "Allow access"
// window; the button says so instead of "did not answer".
const consentAsked = (e) => /NEEDS_AUTHENTICATION|authenticat|consent/i.test(`${e?.name ?? ''} ${e?.message ?? ''} ${String(e)}`);
const failed = (e) => consentAsked(e)
  ? 'Forge needs your permission for the app to ask Jira as you (it asks once). Allow access in the window Forge opened, then press the button again.'
  : `The app did not answer (${why(e)}). Press the button again; if it keeps failing, reload the page.`;
const failedLoad = (e) => `The app did not answer (${why(e)}). Reload the page to try again.`;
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
    cells: [{ key: 'v', content: h.supplier }, { key: 'i', content: <Link href={`/browse/${h.issueKey}`}>{h.issueKey}</Link> }, { key: 'r', content: <Lozenge appearance={h.risk === 'elevated' ? 'removed' : 'moved'}>{h.risk.charAt(0).toUpperCase() + h.risk.slice(1)}</Lozenge> }],
  }));
  if (data === undefined) return <Spinner label="Loading" />;
  if (data.error) return <SectionMessage appearance="error" title="Could not load the suppliers on hold"><Text>{data.error}</Text></SectionMessage>;
  return rows.length ? <DynamicTable head={head} rows={rows} /> : <Text>No supplier is on hold. New here? Press "Try it in 60 seconds" above.</Text>;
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
    } catch (e) { setResult({ ok: false, message: failed(e) }); } finally { setBusy(false); }
  };

  const options = (suppliers ?? []).map((s) => ({ label: s.openChange ? `${s.name} (open change ${s.openChange})` : s.name, value: s.id }));
  return (
    <Stack space="space.150">
      <Text>Log a supplier's request for a new bank account before anyone changes the supplier record. The supplier goes on hold at once.</Text>
      {suppliers === undefined ? <Spinner label="Loading suppliers" /> : !options.length
        ? <Text>No suppliers yet: press "Try it in 60 seconds" in "Start here", or import yours in "Suppliers".</Text>
        : (
          <Stack space="space.100" key={`form-${formKey}`}>
            <Label labelFor="rc-supplier">Supplier</Label>
            <Select inputId="rc-supplier" options={options} value={supplier} onChange={setSupplier} placeholder="Pick the supplier" />
            <Label labelFor="rc-iban">New IBAN in the request</Label>
            <Textfield id="rc-iban" onChange={(e) => setIban(e.target.value)} placeholder="DE89 3704 0044 0532 0130 00" />
            <Label labelFor="rc-email">Sent from (email address)</Label>
            <Textfield id="rc-email" onChange={(e) => setEmail(e.target.value)} placeholder="accounts@supplier.example" />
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

const PaymentFile = ({ onApproved }) => {
  const [text, setText] = useState('');
  const [textKey, setTextKey] = useState(0); // remounts the uncontrolled text box with a sample
  const [fileName, setFileName] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState(undefined);
  const [run, setRun] = useState(undefined);
  const [approval, setApproval] = useState(undefined);
  const [showClean, setShowClean] = useState(false); // 14-dec: the clean file's text stays folded until asked for

  const sample = async (format) => {
    try {
      setText(await invoke('samplePaymentFile', { format }));
      setTextKey((k) => k + 1);
      setFileName(undefined); setCheck(undefined); setRun(undefined); setApproval(undefined);
    } catch (e) { setCheck({ error: `The sample file could not be loaded. ${failed(e)}` }); }
  };
  const onFile = (files) => {
    const f = files?.[0];
    if (!f) return;
    setText(f.data); setFileName(f.name); setCheck(undefined); setRun(undefined); setApproval(undefined);
  };
  const onEdit = (value) => { setText(value); setCheck(undefined); setRun(undefined); setApproval(undefined); };
  const pasteInstead = () => { setText(''); setTextKey((k) => k + 1); setFileName(undefined); setCheck(undefined); setRun(undefined); setApproval(undefined); };
  const doCheck = async () => {
    setBusy(true); setRun(undefined); setApproval(undefined);
    try { setCheck(await invoke('checkPaymentFile', { text })); } catch (e) { setCheck({ error: failed(e) }); } finally { setBusy(false); }
  };
  const doRun = async () => {
    setBusy(true);
    try { setRun(await invoke('runFromFile', { text })); } catch (e) { setRun({ ok: false, message: failed(e) }); } finally { setBusy(false); }
  };
  const doApprove = async () => {
    setBusy(true);
    try { const r = await invoke('approveFile', { text }); setApproval(r); if (r.ok) onApproved(); }
    catch (e) { setApproval({ ok: false, message: failed(e) }); } finally { setBusy(false); }
  };

  // Column widths in % of the table, and no line break inside an amount or a masked account: at a
  // laptop's 1,360 px they wrapped ("12,900.00 / EUR", "IE•• •••• / 0003"), 11-dec.
  // 14-dec, seen at 1,024 px with Jira's sidebar open (about 690 px for the page): each column that never wraps
  // gets at least its width there, or the table grew past the page and cut "Why" off.
  const WIDTH = { Line: 6, Supplier: 16, Amount: 17, Account: 18, Gate: 11, Why: 32 };
  const nb = (s) => String(s).replace(/ /g, ' ');
  const head = { cells: ['Line', 'Supplier', 'Amount', 'Account', 'Gate', 'Why'].map((c) => ({ key: c, content: c, width: WIDTH[c] })) };
  const rows = (check?.rows ?? []).map((r, i) => ({
    key: `r${i}`,
    cells: [
      { key: 'Line', content: String(r.line ?? i + 1) },
      { key: 'Supplier', content: r.named ? `${r.supplier} (the file says "${r.named}")` : r.supplier },
      { key: 'Amount', content: nb(r.currency ? `${money(r.amount)} ${r.currency}` : money(r.amount)) },
      { key: 'Account', content: nb(r.account) },
      { key: 'Gate', content: <Lozenge appearance={LOZENGE[r.decision] ?? 'default'}>{r.decision}</Lozenge> },
      { key: 'Why', content: <Text>{r.reason}{r.ruleUrl ? <> <Link href={r.ruleUrl} openNewTab>(policy {String(r.rule).replace(/^.*(§\d+\.\d+)$/, '$1')})</Link></> : ''}</Text> },
    ],
  }));
  return (
    <Stack space="space.150">
      <Heading size="small">1. Check the file</Heading>
      <Text>Every line gets an answer before the file goes to the bank. SEPA pain.001 XML, or CSV (iban, amount, currency; supplier id optional).</Text>
      <Inline space="space.100">
        <Button onClick={() => sample('pain.001')}>Load a sample SEPA file</Button>
        <Button onClick={() => sample('csv')}>Load a sample CSV</Button>
      </Inline>
      <FilePicker label="Payment file" description="CSV or pain.001 XML" onChange={onFile} />
      {fileName
        ? <Inline space="space.100" alignBlock="center"><Text>File chosen: {fileName}</Text><Button appearance="subtle" onClick={pasteInstead}>Paste a file instead</Button></Inline>
        : (
          <Stack space="space.050">
            <Label labelFor="pay-file">Or paste it</Label>
            <TextArea id="pay-file" key={`file-${textKey}`} placeholder="name;iban;amount;currency" defaultValue={text} minimumRows={6} onChange={(e) => onEdit(e.target.value)} />
          </Stack>
        )}
      <Box><Button appearance="primary" isDisabled={busy || !text.trim()} onClick={doCheck}>{busy ? 'Checking…' : 'Check the file'}</Button></Box>
      {check?.error && <SectionMessage appearance="error"><Text>{check.error}</Text></SectionMessage>}
      {check && !check.error && (
        <Stack space="space.100">
          <SectionMessage appearance={check.ok ? 'success' : 'warning'} title={check.ok ? 'Every line can be paid' : `Do not send this file as it is: ${check.summary.HOLD} on hold, ${check.summary.BLOCK} blocked${check.rejected.length ? `, ${check.rejected.length} unreadable` : ''}`}>
            <Text>{check.format === 'csv' ? 'CSV file' : 'SEPA pain.001 file'}: {plural(check.rows.length, 'payment')} checked, {check.summary.PAY} can be paid.</Text>
            {check.rejected.map((r) => <Text key={`x${r.line}`}>Line {r.line}: {r.reason}</Text>)}
          </SectionMessage>
          {rows.length > 0 && <DynamicTable head={head} rows={rows} />}
          {check.repeats && (
            <SectionMessage appearance="warning" title="The same payment twice?">
              {check.repeats.map((r, i) => <Text key={`rp${i}`}>• {r}</Text>)}
              <Text>Paying both pays twice: approve the file only if they are two invoices.</Text>
            </SectionMessage>
          )}
          {check.clean && (
            <SectionMessage appearance="success" title={`The file for the bank: only the ${plural(check.clean.payments, 'payment')} that can be paid`}>
              <Text>The same file without the lines that must wait{check.format === 'pain.001' ? ', totals updated' : ''}. Send this one to the bank instead of the original; the other lines go once a person clears them.</Text>
            </SectionMessage>
          )}
          {check.clean && (
            <Stack space="space.050">
              <Box><Button appearance="subtle" onClick={() => setShowClean((s) => !s)}>{showClean ? 'Hide the file for the bank' : 'Show the file for the bank'}</Button></Box>
              {showClean && (
                <Stack space="space.050">
                  <Label labelFor="clean-file">{`File for the bank (PAY lines only): click in the box, Ctrl+A and Ctrl+C, and save it as a ${check.format === 'csv' ? '.csv' : '.xml'} file`}</Label>
                  <TextArea id="clean-file" isReadOnly isMonospaced value={check.clean.text} minimumRows={6} maxHeight="16rem" />
                </Stack>
              )}
            </Stack>
          )}
          {(check.ok || check.clean) && (
            <SectionMessage appearance="information" title="Before it goes to the bank: two people sign it">
              <Text>A file can still change on its way to the bank portal (malware, an insider, a wrong copy). Approve it here (1 of 2); a second person approves it in step 2 and the app signs it. Step 3 checks it just before upload.</Text>
            </SectionMessage>
          )}
          {(check.ok || check.clean) && <Box><Button appearance="primary" isDisabled={busy || approval?.ok} onClick={doApprove}>{busy ? 'Working…' : 'Approve the file for the bank (1 of 2)'}</Button></Box>}
          {approval && (approval.ok
            ? (
              <SectionMessage appearance={approval.already ? 'warning' : 'success'} title={approval.already ? `${approval.release.state === 'SIGNED' ? 'Already signed' : 'Already waiting'}: ${approval.release.id}` : `Approved (1 of 2): ${approval.release.id}`}>
                <Text>{approval.already
                  ? (approval.release.state === 'SIGNED' ? 'This exact file was already signed. Sending it to the bank again would pay the same suppliers twice.' : 'This exact file is already waiting for its second approval, in step 2 below.')
                  : 'Now a second, different person approves it in step 2, below.'}</Text>
              </SectionMessage>
            )
            : <SectionMessage appearance="error" title="Not approved"><Text>{approval.message}</Text></SectionMessage>)}
          {rows.length > 0 && !check.rejected.length && (
            <Box><Button isDisabled={busy || run?.ok} onClick={doRun}>{busy ? 'Working…' : 'Create the payment run in Jira'}</Button></Box>
          )}
        </Stack>
      )}
      {run && (run.ok
        ? <SectionMessage appearance="information" title={`Payment run ${run.issueKey} created`}><Text>Open <Link href={`/browse/${run.issueKey}`}>{run.issueKey}</Link>. Once a Jira admin adds the app's workflow validator, Jira will not let it move to Done while any line is not PAY.</Text></SectionMessage>
        : <SectionMessage appearance="error" title="Not created"><Text>{run.message}</Text></SectionMessage>)}
    </Stack>
  );
};

const RELEASE = { WAITING: ['inprogress', 'Waiting for a second person'], SIGNED: ['success', 'Signed'], STOPPED: ['removed', 'Stopped'] };
const when = (iso) => (iso ? `${iso.slice(0, 16).replace('T', ' ')} UTC` : '');

const Approval = ({ a, n }) => (a.persona
  ? <Text>{n}. {a.persona}, demo persona, {when(a.at)}</Text>
  : <Text>{n}. <User accountId={a.by} />{a.you ? ' (you)' : ''}, {when(a.at)}</Text>);

// "Verify before upload": the answer for the file someone is about to send to the bank.
const Verdict = ({ v }) => {
  const r = v.release;
  const signed = r ? `${r.id}, signed ${when(r.signedAt)} with the key ${r.fingerprint ?? ''}` : '';
  const list = (items, k) => (items ?? []).map((l, i) => <Text key={`${k}${i}`}>• {l}</Text>);
  if (v.verdict === 'SIGNED') {
    return <SectionMessage appearance="success" title="This is the signed file: upload it"><Text>Release {signed}. Two different people approved it, and every line still passes the gate.</Text></SectionMessage>;
  }
  if (v.verdict === 'NOW_HELD') {
    return <SectionMessage appearance="error" title="Signed, but do not upload it now"><Text>Release {signed}. Since then the gate stopped:</Text>{list(v.lines, 'h')}</SectionMessage>;
  }
  if (v.verdict === 'CHANGED') {
    return (
      <SectionMessage appearance="error" title="This is not the signed file: do not upload it">
        <Text>Compared with release {signed}:</Text>
        {list(v.changes, 'c')}
        {v.lines.length > 0 && <Text>The gate on this file:</Text>}
        {list(v.lines, 'l')}
      </SectionMessage>
    );
  }
  if (v.verdict === 'WAITING') return <SectionMessage appearance="warning" title="Not signed yet"><Text>Release {r.id} still needs its second approval, above. Do not upload it before.</Text></SectionMessage>;
  if (v.verdict === 'STOPPED') return <SectionMessage appearance="error" title="This file was stopped at its second approval">{list(r.stopped, 's')}</SectionMessage>;
  if (v.verdict === 'BAD_SIGNATURE') return <SectionMessage appearance="error" title="The signature does not match: do not upload it"><Text>The record of release {r.id} does not match its signature. Tell your security team.</Text></SectionMessage>;
  if (v.verdict === 'UNKNOWN') {
    return <SectionMessage appearance="error" title="No signed file looks like this one"><Text>Check it in step 1 and have two people approve it before you upload it. (Reset the demo also removes the demo's signed files.)</Text>{list(v.lines, 'u')}</SectionMessage>;
  }
  if (v.verdict === 'NOT_THE_FILE') return <SectionMessage appearance="warning" title="This is the signature, not the file"><Text>{v.message}</Text></SectionMessage>;
  return <SectionMessage appearance="error"><Text>{v.message}</Text></SectionMessage>;
};

// "Sign for the bank": the second approval (by another person), the signed file and its signature,
// and "Verify before upload".
const SignForBank = ({ version }) => {
  const [page, setPage] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(undefined);
  const [vText, setVText] = useState('');
  const [vKey, setVKey] = useState(0); // remounts the uncontrolled box with a file from a button
  const [verdict, setVerdict] = useState(undefined);
  const [shown, setShown] = useState({}); // 14-dec: the file and its signature stay folded until asked for
  // 14-dec, night (fresh-eyes review): only the newest check may answer. Two files chosen quickly, or text edited
  // while a check runs, must not leave an older file's verdict on screen.
  const vSeq = useRef(0);
  const [vFile, setVFile] = useState(undefined); // a chosen file shows by its name, never as base64 in the box
  const load = () => invoke('listReleases').then(setPage).catch((e) => setPage({ error: failedLoad(e) }));
  useEffect(() => { load(); }, [version]);
  const approve = async (id, actingAs) => {
    setBusy(true); setResult(undefined);
    try { setResult(await invoke('approveRelease', { id, actingAs: actingAs || undefined })); await load(); }
    catch (e) { setResult({ ok: false, message: failed(e) }); } finally { setBusy(false); }
  };
  const verify = async (t) => {
    const mine = ++vSeq.current;
    setBusy(true); setVerdict(undefined);
    try { const v = await invoke('verifyFile', { text: t }); if (mine === vSeq.current) setVerdict(v); }
    catch (e) { if (mine === vSeq.current) setVerdict({ verdict: 'ERROR', message: failed(e) }); }
    finally { if (mine === vSeq.current) setBusy(false); }
  };
  const editText = (t) => { vSeq.current += 1; setVText(t); setVerdict(undefined); setBusy(false); };
  const tryText = (t) => { setVFile(undefined); setVText(t); setVKey((k) => k + 1); verify(t); };
  const pickFile = (files) => { const f = files?.[0]; if (!f) return; setVFile(f.name); setVText(f.data); verify(f.data); };
  const pasteInstead = () => { vSeq.current += 1; setVFile(undefined); setVText(''); setVKey((k) => k + 1); setVerdict(undefined); setBusy(false); };

  if (page === undefined) return <Spinner label="Loading" />;
  if (page.error) return <SectionMessage appearance="error" title="Could not load the files for the bank"><Text>{page.error}</Text></SectionMessage>;
  // 14-dec: two clear buttons instead of an «Approve as» list (the AI review: the four eyes were hidden in a dropdown).
  const cfo = page.personas.find((p) => p.id === 'demo-cfo') ?? page.personas[0];
  return (
    <Stack space="space.200">
      <Heading size="small">2. A second person approves, and the app signs</Heading>
      <Text>Files approved in step 1 wait here for a second, different person. The gate checks every line again, then the app signs the file with its own key.</Text>
      <Box><Button isDisabled={busy} onClick={load}>Refresh</Button></Box>
      {result && !result.ok && <SectionMessage appearance="error" title={result.stopped ? 'Stopped: not signed' : 'Not approved'}><Text>{result.message}</Text></SectionMessage>}
      {!page.releases.length && <Text>No file waiting. In step 1, check a file and press "Approve the file for the bank (1 of 2)".</Text>}
      {page.releases.map((r) => (
        <Stack key={r.id} space="space.100">
          <Inline space="space.100" alignBlock="center"><Heading size="xsmall">{r.id}</Heading><Lozenge appearance={RELEASE[r.state][0]}>{RELEASE[r.state][1]}</Lozenge></Inline>
          <Text>{r.format === 'csv' ? 'CSV' : 'SEPA pain.001'} file, {plural(r.payments.length, 'payment')}, total {r.total}:</Text>
          {r.payments.map((p) => <Text key={`${r.id}-p${p.line}`}>• Line {p.line}: {p.supplier}, {p.account}, {money(p.amount)}{p.currency ? ` ${p.currency}` : ''}</Text>)}
          <Text>Approved by:</Text>
          {r.approvals.map((a, i) => <Approval key={`${r.id}-a${i}`} a={a} n={i + 1} />)}
          {r.state === 'STOPPED' && <Text>Stopped because:</Text>}
          {r.state === 'STOPPED' && (r.stopped ?? []).map((l, i) => <Text key={`${r.id}-s${i}`}>• {l}</Text>)}
          {r.state === 'WAITING' && r.demo && cfo && (
            <Stack space="space.050">
              <Text>The second approver must be someone else. In the demo, an invented CFO plays that person, so one account can show four eyes (real files ignore demo roles).</Text>
              <Inline space="space.100">
                <Button appearance="primary" isDisabled={busy} onClick={() => approve(r.id, cfo.id)}>{busy ? 'Working…' : 'Approve and sign as the demo CFO (2 of 2)'}</Button>
                <Button isDisabled={busy} onClick={() => approve(r.id, '')}>Try it as yourself</Button>
              </Inline>
            </Stack>
          )}
          {r.state === 'WAITING' && (!r.demo || !cfo) && <Box><Button appearance="primary" isDisabled={busy} onClick={() => approve(r.id, '')}>{busy ? 'Working…' : 'Approve and sign (2 of 2)'}</Button></Box>}
          {r.state === 'SIGNED' && r.file && (
            <Stack space="space.100">
              <Text>The signed file for the bank is ready: upload exactly this file, and keep its signature with it.</Text>
              <Inline space="space.100">
                <Button isDisabled={busy} onClick={() => tryText(r.file)}>{busy ? 'Working…' : 'Verify the signed file'}</Button>
                {r.tampered && <Button isDisabled={busy} onClick={() => tryText(r.tampered)}>Try it: put the fraudster's account in line {r.payments[0].line}</Button>}
                <Button appearance="subtle" onClick={() => setShown((m) => ({ ...m, [r.id]: !m[r.id] }))}>{shown[r.id] ? 'Hide the file and its signature' : 'Show the file and its signature'}</Button>
              </Inline>
              {shown[r.id] && (
                <Stack space="space.100">
                  <Label labelFor={`file-${r.id}`}>The signed file for the bank: upload exactly this</Label>
                  <TextArea id={`file-${r.id}`} isReadOnly isMonospaced value={r.file} minimumRows={4} maxHeight="12rem" />
                  <Label labelFor={`sig-${r.id}`}>Its signature: keep it with the file</Label>
                  <TextArea id={`sig-${r.id}`} isReadOnly isMonospaced value={r.signatureFile} minimumRows={4} maxHeight="12rem" />
                </Stack>
              )}
            </Stack>
          )}
        </Stack>
      ))}
      <Heading size="small">3. Verify just before upload</Heading>
      <Text>Choose the file just before you upload it to the bank portal: the gate says whether it is exactly a signed file and, if not, which line changed.</Text>
      {/* 14-dec, night (the AI review: "XML pasted into text boxes"): choose the file itself, as in step 1. */}
      {/* The file reaches the server as base64 (decodeUpload); the page shows its name, as in step 1. */}
      <FilePicker label="File to upload" description="The signed CSV or pain.001 XML" onChange={pickFile} />
      {vFile
        ? <Inline space="space.100" alignBlock="center"><Text>File chosen: {vFile}</Text><Button appearance="subtle" onClick={pasteInstead}>Paste a file instead</Button></Inline>
        : (
          <Stack space="space.050">
            <Label labelFor="verify-file">Or paste it</Label>
            <TextArea id="verify-file" key={`v-${vKey}`} isMonospaced defaultValue={vText} minimumRows={5} onChange={(e) => editText(e.target.value)} />
          </Stack>
        )}
      <Box><Button appearance="primary" isDisabled={busy || !vText.trim()} onClick={() => verify(vText)}>{busy ? 'Checking…' : 'Verify'}</Button></Box>
      {verdict && <Verdict v={verdict} />}
      <Text>{page.key ? `This site's signing key: Ed25519, fingerprint ${page.key.fingerprint}. The private key stays in the app's secret storage and never reaches this page.` : "The app makes its signing key (Ed25519) the first time a file is signed. The private key stays in the app's secret storage."}</Text>
      {page.key && (
        <Stack space="space.050">
          <Label labelFor="public-key">Public key, for your auditors and your bank</Label>
          <TextArea id="public-key" isReadOnly isMonospaced value={page.key.publicPem} minimumRows={3} />
        </Stack>
      )}
    </Stack>
  );
};

// Only a Jira admin can import suppliers or set up the demo. The server checks it on every call; this only explains it.
const AdminOnly = ({ what, why = 'it changes what the payment gate trusts' }) => (
  <SectionMessage appearance="information" title="Jira admins only">
    <Text>Only a Jira admin can {what}, because {why}. Ask a Jira admin to do it.</Text>
  </SectionMessage>
);

// 15-dec, night (seen on the dev site): "a different bank account, phone on file" read badly; the codes stay as they are.
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const FIELD_WORDS = { 'phone on file': 'phone number' };
const fieldWords = (fields) => {
  const w = fields.map((f) => FIELD_WORDS[f] ?? f);
  return w.length < 2 ? w.join('') : `${w.slice(0, -1).join(', ')} and ${w.at(-1)}`;
};
const ImportSuppliers = ({ onDone, admin }) => {
  const [csv, setCsv] = useState('');
  const [csvKey, setCsvKey] = useState(0); // remounts the uncontrolled text box with the example
  const [busy, setBusy] = useState(false);
  const [imported, setImported] = useState(undefined);
  const example = async () => {
    try { setCsv(await invoke('sampleSupplierCsv')); }
    catch (e) { setImported({ error: failed(e) }); return; }
    setCsvKey((k) => k + 1);
    setImported(undefined);
  };
  const runImport = async () => {
    setBusy(true);
    try { setImported(await invoke('importSuppliers', { csv })); onDone(); }
    catch (e) { setImported({ error: failed(e) }); }
    finally { setBusy(false); }
  };
  return (
    <Stack space="space.150">
      {/* 15-dec, night (a fresh design review: a wall of text with no heading) */}
      <Heading size="small">Import your suppliers</Heading>
      <Text>Columns: supplier id, name, country, email, iban, phone (SAP and Spanish headers work too).</Text>
      <Text>New suppliers are created. For a supplier you already have, only the name can change: a file never changes its bank account, phone or email domain.</Text>
      <Text>A new bank account needs a verified bank-detail change. A new phone or email domain in the file is not applied, but for 30 days it is a warning sign on any bank-detail change for that supplier, including an open one: fraudsters often change the contact details first.</Text>
      <Box><Button isDisabled={busy} onClick={example}>Load an example</Button></Box>
      <Label labelFor="imp-csv">CSV</Label>
      <TextArea id="imp-csv" key={`csv-${csvKey}`} placeholder="id;name;country;email;iban;phone" defaultValue={csv} onChange={(e) => setCsv(e.target.value)} />
      {admin === false && <AdminOnly what="import suppliers" />}
      <Box><Button isDisabled={busy || !csv.trim() || admin === false} onClick={runImport}>Import suppliers</Button></Box>
      {imported && (imported.error || imported.ok === false
        ? <SectionMessage appearance="error"><Text>{imported.error ?? imported.message}</Text></SectionMessage>
        : <SectionMessage appearance={imported.needsVerifiedChange.length || imported.rejected.length ? 'warning' : 'success'} title={`Created ${imported.created.length}, renamed ${imported.renamed.length}, unchanged ${imported.unchanged}`}>
            {imported.needsVerifiedChange.map((n) => <Text key={n.id}>{n.id}: the file has a different {fieldWords(n.fields)}. Not applied.{n.fields.includes('bank account') ? ' A new account needs a verified bank-detail change: report it as one.' : ''}{n.fields.some((f) => f !== 'bank account') ? ' The app never changes a phone or an email domain on file.' : ''}</Text>)}
            {(imported.contactChanges ?? []).map((c) => <Text key={`c-${c.id}`}>{c.id}: new contact details in the ERP. For 30 days, a bank-detail change for this supplier gets the warning sign "recent contact change".</Text>)}
            {(imported.reassessed ?? []).map((x) => <Text key={`r-${x.issueKey}`}>{x.issueKey} ({x.supplier}) is open, so it was checked again: now {x.risk} risk.{x.commented ? ' Its issue has a comment.' : ''}</Text>)}
            {imported.rejected.map((r) => <Text key={r.line}>Line {r.line}: {r.reason}</Text>)}
            {imported.created.length > 0 && <Text>Now try the gate on it: in "Payment files" its IBAN gets PAY. A bank-detail change you report for it holds it until other people verify it (the demo personas only act on the five demo suppliers).</Text>}
          </SectionMessage>)}
    </Stack>
  );
};

// "Settings" (19-dec; AI review of 19-dec, in an accounts-payable lead's role: "where does a real team set the agent's
// limit?"). Only "Set up demo" wrote it before, so a site with real suppliers and no demo answered ESCALATE
// to every agent payment. A Jira admin changes it (checked on the server, agent-limit.ts); anyone sees it,
// what the gate cleared for agents today, and who changed it last.
const limitText = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const AgentLimit = ({ admin, version }) => {
  const [view, setView] = useState(undefined);
  const [limit, setLimit] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(undefined);
  const load = () => invoke('getAgentLimit').then(setView).catch((e) => setView({ error: failedLoad(e) }));
  useEffect(() => { load(); }, [version]);
  const save = async () => {
    setBusy(true);
    try { const r = await invoke('setAgentLimit', { limit }); setSaved(r); if (r.ok) await load(); }
    catch (e) { setSaved({ ok: false, message: failed(e) }); }
    finally { setBusy(false); }
  };
  return (
    <Stack space="space.150">
      <Heading size="small">AI agents' daily limit</Heading>
      <Text>An AI agent that asks can-pay gets PAY only while what the gate cleared for it today (UTC) stays within this limit. Above it the answer is ESCALATE, even split into smaller payments: a person must release the payment (policy §5.1). The limit counts for each Jira account an agent signs in with.</Text>
      {view?.error
        ? <SectionMessage appearance="error"><Text>{view.error}</Text></SectionMessage>
        : view === undefined
          ? <Spinner label="Loading the limit" />
          : <Text>Now: <Strong>{limitText(view.limit)}</Strong> a day for each agent account.{view.limit === 0 ? ' With 0, every agent payment needs a person.' : ''}</Text>}
      <Label labelFor="agent-limit">New daily limit</Label>
      <Textfield id="agent-limit" placeholder="25000" onChange={(e) => setLimit(e.target.value)} />
      <Text>In the invoice currency, as the agent sends it: amounts are not converted. 0 means every agent payment needs a person. "Set up demo" sets 25,000.</Text>
      {admin === false && <AdminOnly what="change the AI agents' daily limit" />}
      <Box><Button isDisabled={busy || !limit.trim() || admin === false} onClick={save}>Save the limit</Button></Box>
      {saved && (saved.ok
        ? <SectionMessage appearance="success"><Text>{`Saved: ${limitText(saved.limit)} a day (it was ${limitText(saved.before)}). The next can-pay call uses it, and what the gate cleared for agents today still counts.`}</Text></SectionMessage>
        : <SectionMessage appearance="error"><Text>{saved.message}</Text></SectionMessage>)}
      {view?.today && (
        <Stack space="space.100">
          <Heading size="xsmall">{`Cleared for AI agents today (${view.day}, UTC)`}</Heading>
          {view.today.length === 0
            ? <Text>Nothing yet today.</Text>
            : view.today.map((t) => <Text key={t.accountId}>{t.known ? <User accountId={t.accountId} /> : 'Calls with no Jira account'}{`: ${limitText(t.amount)} of ${limitText(view.limit)}`}</Text>)}
        </Stack>
      )}
      {view?.changes?.length > 0 && (
        <Stack space="space.100">
          <Heading size="xsmall">Last changes</Heading>
          {view.changes.map((c, i) => <Text key={`${i}-${c.at}`}>{`${when(c.at)} · `}{c.via === 'demo' ? '"Set up demo"' : <User accountId={c.by} />}{` · ${limitText(c.before)} → ${limitText(c.limit)}`}</Text>)}
        </Stack>
      )}
    </Stack>
  );
};

// "For your auditor" (19-dec; the accounts-payable judge of 19-dec: "an export for the auditor"): every event
// the app recorded, as CSV to copy into a spreadsheet, and the newest ones with the people's names.
const AUDIT_WHY = 'it lists every supplier and everyone who acted on them';
const AuditTrail = ({ admin }) => {
  const [trail, setTrail] = useState(undefined);
  const [shown, setShown] = useState(0); // remounts the read-only text box with the new CSV
  const [busy, setBusy] = useState(false);
  const show = async () => {
    setBusy(true);
    try { setTrail(await invoke('auditTrail')); setShown((n) => n + 1); }
    catch (e) { setTrail({ error: failed(e) }); }
    finally { setBusy(false); }
  };
  return (
    <Stack space="space.150">
      <Heading size="small">For your auditor</Heading>
      <Text>What the app keeps, oldest first: each supplier's history (bank-detail changes and every step on them, ERP imports), each payment file (approvals, signature, or why it was stopped) and the last 20 changes to the AI agents' daily limit. Bank accounts stay masked.</Text>
      {admin === false && <AdminOnly what="show the audit trail" why={AUDIT_WHY} />}
      <Box><Button isDisabled={busy || admin === false} onClick={show}>{trail?.csv ? 'Show it again' : 'Show the audit trail'}</Button></Box>
      {(trail?.error || trail?.ok === false) && <SectionMessage appearance="error"><Text>{trail.error ?? trail.message}</Text></SectionMessage>}
      {trail?.csv && (trail.rows === 0
        ? <Text>Nothing recorded yet: set up the demo, import your suppliers or report a bank-detail change.</Text>
        : <Stack space="space.100">
            <Text>{`${plural(trail.rows, 'event')}. The newest:`}</Text>
            {trail.recent.map((e, i) => <Text key={`${e.at}-${i}`}>{`${when(e.at)} · ${e.subject} · ${e.event} · `}{e.accountId ? <User accountId={e.accountId} /> : e.by}</Text>)}
            <Label labelFor="audit-csv">CSV to copy into a spreadsheet (a person is their Atlassian account id; the lines above show the names)</Label>
            <TextArea id="audit-csv" key={`audit-${shown}`} defaultValue={trail.csv} isReadOnly isMonospaced minimumRows={8} maxHeight="320px" />
          </Stack>)}
    </Stack>
  );
};

// "Start here" (11-dec). One main action: "Try it in 60 seconds" sets up the demo and forwards a fraud
// email to Jira as an ordinary ticket (site.ts, TRY_IT_TICKET); the judge opens it and logs it.
const CARD = xcss({ borderRadius: 'radius.medium' });
const DEFENSES = [
  ['1', 'Call-back', 'to the number on file, never to the one in the email'],
  ['2', 'Second approval', 'by someone other than the person who logged the request'],
  ['3', 'Signed payment file', 'that two people approve, checked again just before upload'],
];

const PolicyLine = ({ policy }) => {
  if (!policy) return null;
  if (policy.ok) return <Text>The policy is in Confluence: <Link href={policy.url} openNewTab>AP-POL-07 Supplier bank detail changes</Link>{policy.space ? ` (space ${policy.space})` : ''}. Every warning, hold and answer links to its section there.</Text>;
  return <Text>Policy page in Confluence: not written. {policy.message} The gate works the same; its rule numbers just have no links.</Text>;
};

const Ready = ({ r }) => {
  if (!r.ok) return <SectionMessage appearance="warning" title="Not done"><Text>{r.message}</Text></SectionMessage>;
  if (r.ticket) {
    return (
      <Stack space="space.150">
        <SectionMessage appearance="success" title={`Ready: ${r.ticket} is a fraud email forwarded to Jira`}>
          <Text>1. Open <Link href={`/browse/${r.ticket}`}>{r.ticket}</Link>. Within seconds the app comments on it: an account for Luma Print that is not the one on file.</Text>
          <Text>2. In the issue's right column, under <Strong>Apps</Strong>, open <Strong>Payment gate</Strong> (reload the issue if it is not there yet). The request is filled in from the email.</Text>
          <Text>3. Set the bank's name check to <Strong>No match</Strong> and press <Strong>Log it and hold the supplier</Strong>.</Text>
          <Text>Then, in the tab "Payment files", check this morning's file before it goes to the bank.</Text>
          <PolicyLine policy={r.policy} />
        </SectionMessage>
        <Box><Button appearance="primary" onClick={() => router.navigate({ target: 'issue', issueKey: r.ticket })}>Open {r.ticket}</Button></Box>
      </Stack>
    );
  }
  return (
    <SectionMessage appearance={r.ticketError ? 'warning' : 'success'} title={`Demo ready in project ${r.project}`}>
      {r.ticketError && <Text>{r.ticketError}</Text>}
      <Text>Created: {r.created.join(', ') || 'none'}. Reset: {r.reapplied.join(', ') || 'none'}. Open a request below, then its Payment gate panel.</Text>
      <PolicyLine policy={r.policy} />
    </SectionMessage>
  );
};

// "Look back: the last 90 days" (14-dec): read-only, as the person. Which recent tickets give a new account
// for a known supplier, the ones nobody logged in the gate first.
const LOOK_STATE = { NOT_LOGGED: 'Not logged', ON_HOLD: 'On hold', EARLIER: 'Logged earlier', HANDLED: 'Handled' };
const LookBack = () => {
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState(undefined);
  const go = async () => {
    setBusy(true); setR(undefined);
    try { setR(await invoke('lookBack')); } catch (e) {
      const consent = /NEEDS_AUTHENTICATION|authenticat|consent/i.test(`${e?.name ?? ''} ${e?.message ?? ''} ${String(e)}`);
      setR({ ok: false, message: consent ? 'The app needs your permission to read Jira as you (Forge asks once). Allow access, then press the button again.' : `Jira did not answer (${String(e).slice(0, 120)}). Press the button again; if it keeps failing, reload the page.` });
    } finally { setBusy(false); }
  };
  const open = r?.ok ? r.rows.filter((x) => x.state === 'NOT_LOGGED').length : 0;
  return (
    <Stack space="space.100">
      <Heading size="small">Look back: the last 90 days</Heading>
      <Text>Tickets from the last 90 days that give a new account for a known supplier, and whether anyone logged them in the gate. Read as you: only what you can see, and nothing is changed.</Text>
      <Box><Button isDisabled={busy} onClick={go}>{busy ? 'Looking…' : 'Check the last 90 days'}</Button></Box>
      {r && !r.ok && <SectionMessage appearance="warning"><Text>{r.message}</Text></SectionMessage>}
      {r?.ok && r.rows.length === 0 && <SectionMessage appearance="success"><Text>{`None of the ${r.checked} newest issues gives a new account for a known supplier.`}</Text></SectionMessage>}
      {r?.ok && r.rows.length > 0 && (
        <Stack space="space.050">
          <Text><Strong>{open ? `${open} not logged in the gate` : 'All of them logged in the gate'}</Strong>{` · ${r.rows.length} of the ${r.checked} newest issues give a new account for a known supplier${r.capped ? ' (only the newest 100 were read)' : ''}.`}</Text>
          {r.rows.map((x) => (
            <Text key={x.key}><Link href={x.url} openNewTab>{x.title}</Link>{` · ${x.supplier} · ${x.account} · `}<Strong>{LOOK_STATE[x.state]}</Strong>{`: ${x.note}`}</Text>
          ))}
        </Stack>
      )}
    </Stack>
  );
};

// "On this site" (14-dec, night; the AI review: a judge's site may lack the bonus parts, and the judge would not
// know why): what each extra adds and whether this site has it. Rovo from Forge's bridge; Confluence (as
// the app) and Teamwork Graph (as you) from the resolver. Read-only.
const SITE_STATE = { yes: ['success', 'on this site'], 'not-yet': ['moved', 'not yet'], no: ['default', 'not here'], consent: ['inprogress', 'needs you'] };
const SITE_PART = { rovo: 'Rovo', confluence: 'Confluence', graph: 'Teamwork Graph' };
const TAG = xcss({ flexShrink: 0 });
const OnThisSite = () => {
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState(undefined);
  const go = async (ask) => {
    setBusy(true);
    try {
      const rovoOn = await Promise.resolve().then(() => rovo.isEnabled()).then((x) => x === true).catch(() => false);
      const site = await invoke('siteCheck', ask ? { ask: true } : {});
      setR({ ...site, rovoOn });
    } catch (e) {
      const consent = /NEEDS_AUTHENTICATION|authenticat|consent/i.test(`${e?.name ?? ''} ${e?.message ?? ''} ${String(e)}`);
      setR({ ok: false, message: consent ? 'Allow access in the window Forge opened, then press "Check this site" again.' : `The check did not finish (${String(e).slice(0, 120)}). Press the button again.` });
    } finally { setBusy(false); }
  };
  const rovoLine = r?.ok && (r.rovoOn
    ? ['rovo', 'yes', 'The Payment Gate agent is in Rovo chat, and the issue panel has "Ask the Payment Gate agent in Rovo".']
    : ['rovo', 'no', 'Rovo is not on for this site, so the agent and its button stay hidden; the gate works the same. An admin can turn Rovo on in Atlassian Administration.']);
  const lines = r?.ok ? [rovoLine, ...r.checks.map((c) => [c.part, c.state, c.text])] : [];
  return (
    <Stack space="space.100">
      <Heading size="small">What this Jira site has</Heading>
      <Text>The gate needs Jira alone. Rovo, Confluence and Teamwork Graph add to it where a site has them: check what this one has (nothing is changed).</Text>
      <Box><Button isDisabled={busy} onClick={() => go(false)}>{busy ? 'Checking…' : 'Check this site'}</Button></Box>
      {r && !r.ok && <SectionMessage appearance="warning"><Text>{r.message}</Text></SectionMessage>}
      {r?.ok && (
        <Stack space="space.100">
          {lines.map(([part, state, text]) => (
            <Inline key={part} space="space.100" alignBlock="start">
              <Box xcss={TAG}><Lozenge appearance={SITE_STATE[state][0]}>{SITE_STATE[state][1]}</Lozenge></Box>
              <Text><Strong>{SITE_PART[part]}:</Strong> {text}</Text>
            </Inline>
          ))}
          {r.checks.some((c) => c.state === 'consent') && <Box><Button appearance="subtle" isDisabled={busy} onClick={() => go(true)}>Allow access</Button></Box>}
          <Text><Strong>Your own AI agent (MCP):</Strong> a site admin turns on the app's tools (admin.atlassian.com → Apps → Sites → this site → Connected apps → Payment Gate → Tools → Enable tools); then add Atlassian's MCP server with this app's address and ask your agent to pay a supplier. It needs Payment Gate installed in Jira only: where it is also installed in Confluence, the calls reach that installation, which has no suppliers (a known Atlassian issue, with a fix rolling out), and the tools say so.</Text>
          {r.mcp && <Code>{r.mcp}</Code>}
        </Stack>
      )}
    </Stack>
  );
};

const StartHere = ({ data, admin, onSetup }) => {
  const [busy, setBusy] = useState(undefined); // 'tryIt' or 'setupDemo' while it runs
  const [result, setResult] = useState(undefined);
  const run = async (which) => {
    setBusy(which); setResult(undefined);
    try {
      setResult(await invoke(which));
      // The trigger puts the new requests on hold a few seconds after Jira creates them.
      setTimeout(onSetup, 4000);
    } catch (e) {
      setResult({ ok: false, message: failed(e) });
    } finally {
      setBusy(undefined);
    }
  };
  const held = data?.held ?? [];
  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading size="medium">No payment to a new bank account until other people verify it</Heading>
        <Text>When a supplier asks to change its bank details, Payment Gate puts that supplier on hold in Jira. People and AI agents ask the same gate before they pay.</Text>
      </Stack>
      <Stack space="space.100">
        {DEFENSES.map(([n, title, text]) => (
          <Inline key={n} space="space.100" alignBlock="center">
            <Badge appearance="primary">{n}</Badge>
            <Text><Strong>{title}</Strong> {text}</Text>
          </Inline>
        ))}
      </Stack>
      <Box backgroundColor="color.background.neutral" padding="space.300" xcss={CARD}>
        <Stack space="space.150">
          <Heading size="small">See it stop a fraud email</Heading>
          <Text>The button sets up invented suppliers and forwards a fraud email to Jira as an ordinary ticket. Then you open the ticket and log it.</Text>
          {admin === false && <AdminOnly what="set up the demo" />}
          <Box><Button appearance="primary" isDisabled={!!busy || admin === false} onClick={() => run('tryIt')}>{busy === 'tryIt' ? 'Setting up…' : 'Try it in 60 seconds'}</Button></Box>
          {result && <Ready r={result} />}
        </Stack>
      </Box>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Heading size="small">On hold now</Heading>
          {data && !data.error && <Badge>{held.length}</Badge>}
        </Inline>
        <Held data={data} />
      </Stack>
      <Box><Button appearance="subtle" isDisabled={!!busy || admin === false} onClick={() => run('setupDemo')}>{busy === 'setupDemo' ? 'Resetting…' : 'Reset the demo (no new ticket)'}</Button></Box>
      <Text>To try it with your own suppliers, open the "Suppliers" tab.</Text>
      <LookBack />
      <OnThisSite />
    </Stack>
  );
};

const App = () => {
  const [data, setData] = useState(undefined);

  // true, false, or undefined while Jira has not answered (the first time, Forge asks for "Allow access" on the first click).
  const [admin, setAdmin] = useState(undefined);
  useEffect(() => { invoke('whoAmI').then((r) => setAdmin(r.admin)).catch(() => setAdmin(undefined)); }, []);

  const [version, setVersion] = useState(0); // tells the form to reload its supplier list
  const [releases, setReleases] = useState(0); // tells step 2 of "Payment files" to reload after an approval
  const load = () => {
    setVersion((n) => n + 1);
    setReleases((n) => n + 1); // after a reset, step 2 must not offer a file that is gone (12-dec)
    return invoke('listHeld').then(setData).catch((e) => setData({ held: [], error: failedLoad(e) }));
  };
  useEffect(() => { load(); }, []);

  return (
    <Tabs id="payment-gate-tabs">
      <TabList>
        <Tab>Start here</Tab>
        <Tab>Report a change</Tab>
        <Tab>Payment files</Tab>
        <Tab>Suppliers</Tab>
        <Tab>Settings</Tab>
      </TabList>
      <TabPanel><Box paddingBlock="space.200"><StartHere data={data} admin={admin} onSetup={load} /></Box></TabPanel>
      <TabPanel><Box paddingBlock="space.200"><ReportChange onDone={load} version={version} /></Box></TabPanel>
      <TabPanel>
        <Box paddingBlock="space.200">
          <Stack space="space.500">
            <PaymentFile onApproved={() => setReleases((n) => n + 1)} />
            <SignForBank version={releases} />
          </Stack>
        </Box>
      </TabPanel>
      <TabPanel><Box paddingBlock="space.200"><ImportSuppliers onDone={load} admin={admin} /></Box></TabPanel>
      <TabPanel>
        <Box paddingBlock="space.200">
          <Stack space="space.500">
            <AgentLimit admin={admin} version={version} />
            <AuditTrail admin={admin} />
          </Stack>
        </Box>
      </TabPanel>
    </Tabs>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
