import type { ConditionVideoDTO, HandoverDTO, PickupReadiness } from '@valleyride/shared';
import { SUPPORT_PHONE } from './legal';

/** GET /bookings/:id/handover: what the rider's booking and pickup pages (and the desk) poll. */
export interface HandoverView {
  registrationNo: string | null; colour: string | null;
  pickup: HandoverDTO | null; return: HandoverDTO | null;
  video: { pickup: ConditionVideoDTO; return: ConditionVideoDTO };
  readiness: PickupReadiness; termsVersion: string;
  /** Rent and deposit taken at the desk in cash or UPI, else null (paid online). */
  paidAtDesk: 'CASH' | 'UPI' | null;
}

/**
 * The condition video goes to the support WhatsApp (+91 97626 97523), never the Valley Ride Capital line, with the
 * booking code, bike and number plate already typed so the desk can match it.
 */
export function conditionVideoLink(o: { code: string; moment: 'Pickup' | 'Return'; bike: string; registrationNo: string | null }) {
  const text = [o.code, `${o.moment} video`, o.bike, o.registrationNo].filter(Boolean).join(' · ');
  return `https://wa.me/${SUPPORT_PHONE.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
}
