import { splitInclusiveGst } from './pricing';
import { SLIP_RULES, slipClock } from './terms';

/**
 * Cancellation policy from the architecture document's booking prototype: full refund of the rental more than
 * 24 h before pickup, 50% within 24 h; the deposit is always refunded. Confirm with the owner before launch.
 */
export const FULL_REFUND_HOURS = 24;
export const LATE_REFUND_PCT = 50;

export function cancellationRefund(b: { totalPaise: number; depositPaise: number; startAt: Date | string }, now = new Date()) {
  const rentalPaidPaise = b.totalPaise - b.depositPaise;
  const hoursToPickup = (new Date(b.startAt).getTime() - now.getTime()) / 3_600_000;
  const pct = hoursToPickup > FULL_REFUND_HOURS ? 100 : LATE_REFUND_PCT;
  const rentalRefundPaise = Math.round((rentalPaidPaise * pct) / 100);
  return { pct, rentalPaidPaise, rentalRefundPaise, depositRefundPaise: b.depositPaise, refundPaise: rentalRefundPaise + b.depositPaise };
}
export type CancellationRefund = ReturnType<typeof cancellationRefund>;

const IST_OFFSET_MS = 5.5 * 3_600_000;
const istDay = (d: Date) => Math.floor((d.getTime() + IST_OFFSET_MS) / 86_400_000);
const istMinutes = (d: Date) => Math.floor(((d.getTime() + IST_OFFSET_MS) % 86_400_000) / 60_000);
const toMinutes = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number) as [number, number]; return h * 60 + m; };

/**
 * Late return under the slip (term 6), D2 in docs/RENTAL-SLIP-PICKUP-DESIGN.md. Back after the booked time but on
 * the same day by 9:00 PM: no charge. After 9:00 PM: ₹150 once. On a later day: each extra day at the day rate,
 * plus the ₹150 if after 9:00 PM. Amounts include GST.
 */
export function lateReturn(endAt: Date | string, returnedAt: Date | string, pricePerDayPaise: number) {
  const due = new Date(endAt), back = new Date(returnedAt);
  const lateMinutes = (back.getTime() - due.getTime()) / 60_000;
  if (lateMinutes <= 0) return { lateHours: 0, lateDays: 0, afterCutoff: false, inclGstPaise: 0 };
  const lateDays = Math.max(0, istDay(back) - istDay(due));
  const afterCutoff = istMinutes(back) > toMinutes(SLIP_RULES.lateFeeAfter);
  return {
    lateHours: Math.ceil(lateMinutes / 60), lateDays, afterCutoff,
    inclGstPaise: lateDays * pricePerDayPaise + (afterCutoff ? SLIP_RULES.lateFeePaise : 0),
  };
}

/**
 * What comes out of the deposit at return, by the slip's rules: extra km and late return (both including GST, split
 * out for the invoice), helmets and papers not returned, and damage from the inspection. Anything above the deposit
 * is shown as still owed.
 */
export function returnCharges(
  b: { kmIncluded: number; endAt: Date | string; depositPaise: number },
  m: { extraKmPaise: number; pricePerDayPaise: number },
  r: {
    odometerStartKm: number; odometerEndKm: number; returnedAt: Date | string; damagePaise?: number;
    helmetsIssued?: number; helmetsReturned?: number; papersReturned?: boolean;
    /** Missing papers have no fixed price: the desk enters what was decided with the owner at return. */
    papersChargePaise?: number;
  },
) {
  const kmRidden = Math.max(0, r.odometerEndKm - r.odometerStartKm);
  const extraKm = Math.max(0, kmRidden - b.kmIncluded);
  const extraKmSplit = splitInclusiveGst(extraKm * m.extraKmPaise);
  const late = lateReturn(b.endAt, r.returnedAt, m.pricePerDayPaise);
  const lateFeeSplit = splitInclusiveGst(late.inclGstPaise);
  const helmetsMissing = Math.max(0, (r.helmetsIssued ?? 0) - (r.helmetsReturned ?? r.helmetsIssued ?? 0));
  const helmetsPaise = helmetsMissing * SLIP_RULES.helmetMissingPaise;
  const papersPaise = r.papersReturned === false ? (r.papersChargePaise ?? 0) : 0;
  const damagePaise = r.damagePaise ?? 0;
  const taxPaise = extraKmSplit.taxPaise + lateFeeSplit.taxPaise;
  const deductionPaise = extraKmSplit.netPaise + lateFeeSplit.netPaise + taxPaise + helmetsPaise + papersPaise + damagePaise;
  return {
    kmRidden, extraKm, extraKmPaise: extraKmSplit.netPaise, extraKmTaxPaise: extraKmSplit.taxPaise,
    lateHours: late.lateHours, lateDays: late.lateDays, lateAfterCutoff: late.afterCutoff,
    lateFeePaise: lateFeeSplit.netPaise, lateFeeTaxPaise: lateFeeSplit.taxPaise,
    helmetsMissing, helmetsPaise, papersPaise, damagePaise, taxPaise, deductionPaise,
    refundPaise: Math.max(0, b.depositPaise - deductionPaise),
    owedPaise: Math.max(0, deductionPaise - b.depositPaise),
  };
}
export type ReturnCharges = ReturnType<typeof returnCharges>;

/** "1 extra day + after 9:00 PM" for the late-return line, or null when on time. */
export function describeLate(c: Pick<ReturnCharges, 'lateDays' | 'lateAfterCutoff' | 'lateHours'>) {
  if (!c.lateHours) return null;
  const parts = [
    c.lateDays ? `${c.lateDays} extra ${c.lateDays === 1 ? 'day' : 'days'}` : null,
    c.lateAfterCutoff ? `after ${slipClock(SLIP_RULES.lateFeeAfter)}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' + ') : `${c.lateHours} h late, no charge`;
}
