import { describe, expect, it } from 'vitest';
import { cancellationRefund, describeLate, returnCharges, SLIP_RULES } from '@valleyride/shared';

const now = new Date('2026-10-20T03:30:00Z');
const hoursFromNow = (h: number) => new Date(now.getTime() + h * 3_600_000);

describe('cancellationRefund', () => {
  const b = { totalPaise: 882_001, depositPaise: 500_000 };
  it('refunds everything more than 24 h before pickup', () => {
    expect(cancellationRefund({ ...b, startAt: hoursFromNow(25) }, now)).toEqual({ pct: 100, rentalPaidPaise: 382_001, rentalRefundPaise: 382_001, depositRefundPaise: 500_000, refundPaise: 882_001 });
  });
  it('refunds half the rental within 24 h, and the whole deposit', () => {
    expect(cancellationRefund({ ...b, startAt: hoursFromNow(24) }, now)).toMatchObject({ pct: 50, rentalRefundPaise: 191_001, refundPaise: 691_001 });
  });
});

describe('returnCharges', () => {
  const booking = { kmIncluded: 600, endAt: hoursFromNow(0), depositPaise: 500_000 };
  const hunter = { extraKmPaise: 600, pricePerDayPaise: 119_900 };
  it('deducts 57 km at the listed ₹6 including GST without taxing it again', () => {
    const c = returnCharges(booking, hunter, { odometerStartKm: 1055, odometerEndKm: 1712, returnedAt: hoursFromNow(-0.13) });
    expect(c).toMatchObject({ kmRidden: 657, extraKm: 57, lateHours: 0, refundPaise: 465_800, owedPaise: 0 });
    expect(c.extraKmPaise + c.extraKmTaxPaise).toBe(34_200);
  });
  // Due back at 09:00 IST. The slip: return by 8:00 PM, ₹150 after 9:00 PM; later days at the day rate (D2).
  const at = (h: number) => ({ odometerStartKm: 0, odometerEndKm: 10, returnedAt: hoursFromNow(h) });
  it('charges nothing for a late return on the same day by 9:00 PM', () => {
    const c = returnCharges(booking, hunter, at(11));               // 20:00 IST
    expect(c).toMatchObject({ lateHours: 11, lateDays: 0, lateAfterCutoff: false, lateFeePaise: 0, lateFeeTaxPaise: 0 });
    expect(describeLate(c)).toBe('11 h late, no charge');
  });
  it('charges ₹150 once after 9:00 PM, GST included', () => {
    const c = returnCharges(booking, hunter, at(12.5));             // 21:30 IST
    expect(c.lateFeePaise + c.lateFeeTaxPaise).toBe(SLIP_RULES.lateFeePaise);
    expect(describeLate(c)).toBe('after 9:00 PM');
  });
  it('charges each extra day at the day rate, plus ₹150 after 9:00 PM', () => {
    expect(returnCharges(booking, hunter, at(25))).toMatchObject({ lateDays: 1, lateAfterCutoff: false });
    const c = returnCharges(booking, hunter, at(36.5));            // next day, 21:30 IST
    expect(c.lateFeePaise + c.lateFeeTaxPaise).toBe(119_900 + 15_000);
    expect(describeLate(c)).toBe('1 extra day + after 9:00 PM');
  });
  it('charges ₹1,000 per helmet not returned and the papers amount decided at the desk, without GST', () => {
    const c = returnCharges(booking, hunter, { ...at(0), helmetsIssued: 2, helmetsReturned: 1, papersReturned: false, papersChargePaise: 300_000 });
    expect(c).toMatchObject({ helmetsMissing: 1, helmetsPaise: 100_000, papersPaise: 300_000, taxPaise: 0, deductionPaise: 400_000, refundPaise: 100_000 });
  });
  it('charges nothing for papers when they come back, whatever amount was typed', () => {
    expect(returnCharges(booking, hunter, { ...at(0), papersReturned: true, papersChargePaise: 300_000 }).papersPaise).toBe(0);
    expect(returnCharges(booking, hunter, { ...at(0), papersReturned: false }).papersPaise).toBe(0);
  });
  it('reports anything above the deposit as owed', () => {
    const c = returnCharges(booking, hunter, { odometerStartKm: 0, odometerEndKm: 600, returnedAt: hoursFromNow(0), damagePaise: 700_000 });
    expect(c).toMatchObject({ refundPaise: 0, owedPaise: 200_000 });
  });
});
