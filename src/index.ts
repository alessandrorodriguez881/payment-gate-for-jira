// Forge entry point: thin wiring from Forge events to the tested handlers.
// DRAFT (13-nov-2026): payload shapes come from the Forge docs and must be checked on the dev site (❓):
//  - actions: inputs arrive in `payload`; the caller's accountId in `context`;
//  - validator: `payload.issue.key`; must return { result, errorMessage };
//  - trigger: `event.issue.key`. The structured request is read from an issue property that the
//    JSM form (or "Set up demo") writes; a field-mapping page comes later.
import api, { route } from '@forge/api';
import { KvsStore } from './forge/kvs-store.ts';
import { canPayTool, explainHold, listHeld, onChangeRequest, validateRun } from './forge/handlers.ts';
import type { ChangeRequest, RunLine } from './core/gate.ts';

const store = new KvsStore();
const accountOf = (context: any): string => context?.principal?.accountId ?? context?.accountId ?? 'unknown-agent';

async function issueProperty<T>(issueKey: string, prop: string): Promise<T | undefined> {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${prop}`);
  if (!res.ok) return undefined;
  return ((await res.json()) as { value: T }).value;
}

export async function onIssueCreated(event: any) {
  const key: string = event?.issue?.key;
  const req = key ? await issueProperty<ChangeRequest>(key, 'payment-gate-request') : undefined;
  if (!req) return; // not a bank-detail change request
  await onChangeRequest(store, key, req, event?.atlassianId ?? 'jsm', new Date().toISOString());
}

export async function canPayAction(payload: any, context: any) {
  return canPayTool(store, { vendorId: payload.vendorId, iban: payload.iban, amount: Number(payload.amount) }, accountOf(context));
}

export async function explainHoldAction(payload: any) {
  return explainHold(store, payload.vendorId);
}

export async function listHeldAction(payload: any) {
  return (await listHeld(store)).slice(0, Number(payload?.limit) || 20);
}

export async function validateRunFn(payload: any, context: any) {
  const key: string = payload?.issue?.key;
  const lines = key ? await issueProperty<RunLine[]>(key, 'payment-run-lines') : undefined;
  if (!lines) return { result: false, errorMessage: 'This payment run has no lines recorded by the payment gate.' };
  return validateRun(store, lines, accountOf(context));
}
