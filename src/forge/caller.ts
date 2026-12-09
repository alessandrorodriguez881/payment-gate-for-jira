// Whose daily mandate a can-pay call counts against (9-dec). Only Forge's own context says who is
// asking: the payload is what the caller sent, and an AI agent could write any account into it
// ("context": {"accountId": "cfo"}) to start a fresh daily total on every call. So can-pay never
// reads the payload for this; calls that carry no account from Forge share one total.
export const UNKNOWN_AGENT = 'unknown-agent';

export const agentAccount = (context: any): string =>
  context?.principal?.accountId ?? context?.accountId ?? UNKNOWN_AGENT;
