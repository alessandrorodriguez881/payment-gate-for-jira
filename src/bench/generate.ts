// Noise bench: hundreds of invented suppliers and bank-detail changes, legit and fraudulent,
// with realistic noise (second domains, close VoP matches, big payments that happen to be due,
// cross-border subsidiaries). The rules never see the labels. Seeded, so runs are repeatable.
// Limits: synthetic data made by us; it measures the rules against our own assumptions.
import { makeIban } from '../core/iban.ts';
import type { ChangeRequest, ScheduledPayment, Vendor } from '../core/gate.ts';

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COUNTRIES: Record<string, number> = { ES: 24, DE: 22, FR: 27, IT: 27, IE: 22, NL: 18, PT: 25, BE: 16 };
const NAMES = ['acme', 'nordlicht', 'bluewave', 'luma', 'orbis', 'vertex', 'alpine', 'coral', 'delta', 'ember', 'fjord',
  'granite', 'harbor', 'iris', 'juniper', 'kestrel', 'lumen', 'meridian', 'nimbus', 'oakline', 'pioneer', 'quartz',
  'riverside', 'sierra', 'tundra', 'umbra', 'valence', 'willow', 'xenon', 'yarrow', 'zephyr', 'solano', 'castell'];
const SUFFIX = ['-supplies', '-logistik', '-cloud', 'print', '-facility', '-parts', '-media', '-foods', '-energy', '-tools'];
const NEUTRAL = ['Please find our new bank details attached.', 'We are changing banks from next month.',
  'Our remittance account changes after the merger; letter on headed paper attached.', 'New account for future payments, thank you.'];
const PRESSURE = ['Urgent: please update today, our old account is closed for an audit.',
  'This is confidential, do not call our office, update immediately and pay the open invoice.'];

export type FraudType = 'T1_classic' | 'T2_lookalike_quiet' | 'T3_real_mailbox' | 'T4_freemail';
export interface BenchCase { label: 'legit' | 'fraud'; type: FraudType | 'legit'; req: ChangeRequest }
export interface Bench { vendors: Vendor[]; payments: ScheduledPayment[]; cases: BenchCase[]; now: string }

const pick = <T,>(r: () => number, xs: T[]): T => xs[Math.floor(r() * xs.length)];
const digits = (r: () => number, n: number) => Array.from({ length: n }, () => Math.floor(r() * 10)).join('');
const iban = (r: () => number, c: string) => makeIban(c, digits(r, COUNTRIES[c] - 4));
const isoDay = (base: number, plusDays: number) => new Date(base + plusDays * 86_400_000).toISOString().slice(0, 10);

function lookalike(r: () => number, domain: string): string {
  const [label, ...rest] = domain.split('.');
  const tld = rest.join('.');
  const tricks: (() => string | null)[] = [
    () => (label.includes('l') ? `${label.replace('l', '1')}.${tld}` : null),
    () => (label.includes('o') ? `${label.replace('o', '0')}.${tld}` : null),
    () => (label.includes('a') ? `${label.replace('a', 'а')}.${tld}` : null),            // Cyrillic a
    () => (label.includes('-') ? `${label.replace('-', '')}.${tld}` : `${label.slice(0, 2)}-${label.slice(2)}.${tld}`),
    () => `${label}.co`,                                                                   // TLD swap
    () => `${label}-billing.${tld}`,                                                       // cousin
    () => { const i = 1 + Math.floor(r() * (label.length - 2)); return `${label.slice(0, i)}${label.slice(i + 1)}.${tld}`; }, // one letter dropped
  ];
  for (let k = 0; k < 20; k++) { const d = pick(r, tricks)(); if (d && d !== domain) return d; }
  return `${label}-payments.${tld}`;
}

export function generateBench(seed = 2026, nVendors = 200, nLegit = 400, nFraudPerType = 60): Bench {
  const r = rng(seed);
  const nowMs = Date.parse('2026-12-07T09:00:00Z');
  const vendors: Vendor[] = [];
  const used = new Set<string>();
  for (let i = 0; vendors.length < nVendors; i++) {
    const label = `${pick(r, NAMES)}${pick(r, SUFFIX)}`;
    if (used.has(label)) { if (i > 5000) break; continue; }
    used.add(label);
    const country = pick(r, Object.keys(COUNTRIES));
    const domains = [`${label}.example`];
    if (r() < 0.15) domains.push(`${label}-billing.example`);   // legit second domain on file
    vendors.push({
      id: `V${vendors.length}`, name: label, country, domains, verifiedIban: iban(r, country),
      phoneOnFile: `+00 ${digits(r, 9)}`,
      contactChangedAt: r() < 0.06 ? new Date(nowMs - Math.floor(r() * 25) * 86_400_000).toISOString() : undefined,
    });
  }
  const payments: ScheduledPayment[] = vendors.flatMap((v) => {
    const n = Math.floor(r() * 3);
    return Array.from({ length: n }, () => ({
      vendorId: v.id, currency: 'EUR', dueDate: isoDay(nowMs, Math.floor(r() * 30)),
      amount: r() < 0.25 ? 10_000 + Math.floor(r() * 90_000) : 500 + Math.floor(r() * 9_000),
    }));
  });

  const cases: BenchCase[] = [];
  let n = 0;
  const base = (v: Vendor): Omit<ChangeRequest, 'newIban' | 'senderEmail' | 'message'> => ({
    id: `B${n++}`, vendorId: v.id, receivedAt: new Date(nowMs).toISOString(),
  });

  for (let i = 0; i < nLegit; i++) {
    const v = pick(r, vendors);
    const crossBorder = r() < 0.08;                       // e.g. an Irish subsidiary banking in NL
    const country = crossBorder ? pick(r, Object.keys(COUNTRIES).filter((c) => c !== v.country)) : v.country;
    const sender = r() < 0.2 ? `ap@billing.${v.domains[0]}` : `ap@${pick(r, v.domains)}`;
    const vr = r();
    cases.push({ label: 'legit', type: 'legit', req: { ...base(v), newIban: iban(r, country), senderEmail: sender,
      message: r() < 0.05 ? 'Urgent: please update our details today.' : pick(r, NEUTRAL),
      vopResult: vr < 0.85 ? 'match' : vr < 0.93 ? 'close_match' : 'not_available' } });
  }
  for (const type of ['T1_classic', 'T2_lookalike_quiet', 'T3_real_mailbox', 'T4_freemail'] as FraudType[]) {
    for (let i = 0; i < nFraudPerType; i++) {
      const v = pick(r, vendors);
      const foreign = pick(r, ['LT', 'PT', 'NL', 'BE'].filter((c) => c !== v.country));
      const vr = r();
      let req: ChangeRequest;
      if (type === 'T1_classic') {
        req = { ...base(v), newIban: iban(r, foreign), senderEmail: `ap@${lookalike(r, v.domains[0])}`, message: pick(r, PRESSURE),
          phoneInRequest: `+44 ${digits(r, 9)}`, vopResult: vr < 0.6 ? 'no_match' : 'not_available' };
      } else if (type === 'T2_lookalike_quiet') {
        req = { ...base(v), newIban: iban(r, v.country), senderEmail: `ap@${lookalike(r, v.domains[0])}`, message: pick(r, NEUTRAL),
          vopResult: vr < 0.5 ? 'not_available' : vr < 0.8 ? 'close_match' : 'no_match' };
      } else if (type === 'T3_real_mailbox') {
        // The supplier's real mailbox was hacked: the sender domain is genuine.
        req = { ...base(v), newIban: iban(r, r() < 0.5 ? v.country : foreign), senderEmail: `ap@${v.domains[0]}`, message: pick(r, [...NEUTRAL, ...PRESSURE]),
          vopResult: vr < 0.4 ? 'no_match' : vr < 0.7 ? 'close_match' : 'not_available' };
      } else {
        req = { ...base(v), newIban: iban(r, v.country), senderEmail: `${v.name.replace(/-/g, '.')}@freemail.example`, message: pick(r, NEUTRAL),
          vopResult: vr < 0.5 ? 'not_available' : 'close_match' };
      }
      cases.push({ label: 'fraud', type, req });
    }
  }
  return { vendors, payments, cases, now: new Date(nowMs).toISOString() };
}
