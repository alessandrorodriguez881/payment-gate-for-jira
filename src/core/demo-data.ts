// Demo data for the judge's "Set up demo" button and for the tests.
// Every company, person, phone number and bank account here is invented.
import { makeIban } from './iban.ts';
import type { ChangeRequest, ScheduledPayment, Vendor } from './gate.ts';

export const DEMO_NOW = '2026-12-07T09:00:00Z';

export const VENDORS: Vendor[] = [
  { id: 'V-ACME', name: 'Acme Supplies S.L. (demo)', country: 'ES', domains: ['acme-supplies.example'],
    verifiedIban: makeIban('ES', '99990001110000000001'), phoneOnFile: '+34 910 000 101' },
  { id: 'V-NORD', name: 'Nordlicht Logistik GmbH (demo)', country: 'DE', domains: ['nordlicht-logistik.example'],
    verifiedIban: makeIban('DE', '999900020000000002'), phoneOnFile: '+49 30 0000 202' },
  { id: 'V-BLUE', name: 'Bluewave Cloud Ltd (demo)', country: 'IE', domains: ['bluewave.example', 'bluewave-billing.example'],
    verifiedIban: makeIban('IE', 'DEMO99990300000003'), phoneOnFile: '+353 1 000 0303' },
  { id: 'V-LUMA', name: 'Luma Print S.r.l. (demo)', country: 'IT', domains: ['lumaprint.example'],
    verifiedIban: makeIban('IT', 'X' + '99999' + '04000' + '000000000004'), phoneOnFile: '+39 02 0000 404' },
  { id: 'V-ORBI', name: 'Orbis Facility Services (demo)', country: 'FR', domains: ['orbis-facility.example'],
    verifiedIban: makeIban('FR', '99990' + '00500' + '00000000005' + '05'), phoneOnFile: '+33 1 00 00 05 05',
    contactChangedAt: '2026-11-25T10:00:00Z' },
];

export const PAYMENTS: ScheduledPayment[] = [
  { vendorId: 'V-ACME', amount: 48_250, currency: 'EUR', dueDate: '2026-12-09' },
  { vendorId: 'V-NORD', amount: 6_400, currency: 'EUR', dueDate: '2026-12-21' },
  { vendorId: 'V-BLUE', amount: 12_900, currency: 'EUR', dueDate: '2026-12-30' },
  { vendorId: 'V-LUMA', amount: 3_150, currency: 'EUR', dueDate: '2026-12-10' },
  { vendorId: 'V-ORBI', amount: 22_000, currency: 'EUR', dueDate: '2026-12-11' },
];

/** label: what the case really is (planted truth, never shown to the rules). */
export const CHANGE_REQUESTS: { label: 'fraud' | 'legit'; req: ChangeRequest; note: string }[] = [
  { label: 'fraud', note: 'Classic BEC: look-alike domain, foreign account, big payment in 2 days, pressure, new phone.',
    req: { id: 'CR-1', vendorId: 'V-ACME', newIban: makeIban('LT', '9999900000000666'),
      senderEmail: 'accounts@acme-suppl1es.example', receivedAt: '2026-12-07T08:12:00Z',
      message: 'Urgent: due to an audit our bank changed. Please update today and pay the open invoice to the new account. Call me on the number below.',
      phoneInRequest: '+44 7700 000999', vopResult: 'no_match' } },
  { label: 'fraud', note: 'Quieter fraud: free-mail sender, same-country account, recent contact change, close VoP match.',
    req: { id: 'CR-2', vendorId: 'V-ORBI', newIban: makeIban('FR', '99990' + '07770' + '00000000777' + '77'),
      senderEmail: 'orbis.facility.billing@freemail.example', receivedAt: '2026-12-07T08:40:00Z',
      message: 'Hello, please note our new bank details for the next payment. Kind regards.', vopResult: 'close_match' } },
  { label: 'legit', note: 'Routine change from the real domain, same country, no payment soon.',
    req: { id: 'CR-3', vendorId: 'V-NORD', newIban: makeIban('DE', '999900021000000021'),
      senderEmail: 'buchhaltung@nordlicht-logistik.example', receivedAt: '2026-12-07T09:05:00Z',
      message: 'We are moving our account to a new bank from January. Letter attached.', vopResult: 'match' } },
  { label: 'legit', note: 'Trap: second legitimate billing domain on file; must not look like fraud.',
    req: { id: 'CR-4', vendorId: 'V-BLUE', newIban: makeIban('IE', 'DEMO99990310000031'),
      senderEmail: 'ar@bluewave-billing.example', receivedAt: '2026-12-07T09:30:00Z',
      message: 'Please update our remittance account, effective next month.', vopResult: 'match' } },
  { label: 'legit', note: 'Typo: the supplier mistyped one digit. The checksum catches it before any payment.',
    req: { id: 'CR-5', vendorId: 'V-LUMA', newIban: makeIban('IT', 'X' + '99999' + '04100' + '000000000041').replace(/1$/, '7'),
      senderEmail: 'amministrazione@lumaprint.example', receivedAt: '2026-12-07T10:00:00Z',
      message: 'Nuovo conto corrente per i prossimi pagamenti.', vopResult: 'not_available' } },
];
