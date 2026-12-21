import { formatIST } from '../../../utils/dates';
import { formatPaise } from '../../../utils/money';

export const bookingConfirmedMessage = (b: { code: string; startAt: Date; totalPaise: number }) =>
  `Your Valley Ride booking ${b.code} is confirmed for ${formatIST(b.startAt)}. Paid: ${formatPaise(b.totalPaise)}.`;

export const slipSignedMessage = (code: string) =>
  `Your Valley Ride rental slip for ${code} is signed. Ride safe! Download it any time from My bookings on valleyride.in.`;

export const returnReminderMessage = (b: { code: string; endAt: Date; place: string }) =>
  `Reminder: return booking ${b.code} at ${b.place} by ${formatIST(b.endAt)}. Running late? Extend from the app so the bike isn't booked for someone else.`;

/** desk: 'collect' for money paid at the desk, which the rider picks up there. */
export const refundMessage = (b: { code: string; amountPaise: number; desk: 'collect' | null }) =>
  b.desk ? `Your refund of ${formatPaise(b.amountPaise)} for ${b.code} is ready. You paid at the Dorm Hub desk, so please collect it there.`
    : `A refund of ${formatPaise(b.amountPaise)} for ${b.code} is on its way to the card or UPI you paid with.`;

/** The deposit is handed back at the desk at return, in cash or UPI. */
export const depositBackMessage = (b: { code: string; amountPaise: number; method: 'CASH' | 'UPI' }) =>
  `Ride ${b.code} is complete. Your deposit of ${formatPaise(b.amountPaise)} was given back at the desk ${b.method === 'UPI' ? 'by UPI' : 'in cash'}.`;

export const documentReviewedMessage = (d: { label: string; verified: boolean; note?: string | null }) =>
  d.verified ? `Your ${d.label} is verified. You're all set for pickup.` : `We couldn't accept your ${d.label}${d.note ? ` (${d.note})` : ''}. Please upload a clearer photo in the app before pickup.`;

export const extensionMessage = (b: { code: string; endAt: Date }) =>
  `Booking ${b.code} is extended. New return: ${formatIST(b.endAt)}.`;
