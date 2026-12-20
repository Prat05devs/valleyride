/**
 * The rental terms from the client's paper slip ("Rental / Helmet & Bike Security Receipt"), with the drafting
 * leftovers removed. One source for checkout, the Terms page, the signing step and the rental slip PDF, and for the
 * charge maths in policy.ts, so the wording and the amounts can never disagree.
 *
 * A new version applies only to bookings made after it is published: bookings store the version accepted at
 * checkout, and slips always print that version. Bump TERMS_VERSION whenever the wording or an amount changes.
 */
export const TERMS_VERSION = '2026-12-09';

export const SLIP_RULES = {
  maxPersons: 2,
  /** IST. Bikes go back to the desk by this time. */
  returnBy: '20:00',
  /** IST. Returned after this time on the day of return: the late-return charge applies. */
  lateFeeAfter: '21:00',
  /** ₹150, including GST. */
  lateFeePaise: 15_000,
  /** ₹1,000 per helmet issued and not returned. */
  helmetMissingPaise: 100_000,
  /** Helmets that come with every rental. */
  helmetsIncluded: 2,
} as const;

const inr = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;
const clock = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

export interface RentalTerm { title: string; text: string }

export const RENTAL_TERMS: readonly RentalTerm[] = [
  { title: 'Licence and ID', text: 'You must carry a valid driving licence and provide valid identity proof.' },
  { title: 'Damage', text: 'Any damage to the bike or scooty during the rental period may be charged to you after inspection and assessment.' },
  { title: 'Security deposit', text: 'The security deposit is refundable after the vehicle is inspected and any outstanding charges are settled. Any amount deducted from the deposit is recorded on your rental slip.' },
  { title: 'Helmets', text: `Missing helmet: ${inr(SLIP_RULES.helmetMissingPaise)} per helmet. The helmets issued to you are recorded on your rental slip.` },
  { title: 'Persons on the vehicle', text: `A maximum of ${SLIP_RULES.maxPersons === 2 ? 'two' : SLIP_RULES.maxPersons} persons, including the rider, are allowed on the vehicle.` },
  { title: 'Return time', text: `Return the vehicle by ${clock(SLIP_RULES.returnBy)}. A late-return charge of ${inr(SLIP_RULES.lateFeePaise)} applies after ${clock(SLIP_RULES.lateFeeAfter)}.` },
  { title: 'Vehicle papers', text: 'If the vehicle papers or documents handed to you are not returned, Valley Ride decides the charge at return, based on the cost of replacing them.' },
  { title: 'Fines', text: 'Police/RTO fines or penalties for rash driving, over-speeding, wrong parking or other violations during the rental period are your responsibility, subject to applicable law.' },
  { title: 'Incidents', text: 'Report any accident, seizure, breakdown or other incident to Valley Ride immediately. Responsibility for loss or damage is determined under this rental agreement and applicable law.' },
  { title: 'Jurisdiction', text: 'Disputes are subject to the courts having jurisdiction in Dehradun, Uttarakhand.' },
];

/** "8:00 PM" from "20:00". */
export const slipClock = clock;
