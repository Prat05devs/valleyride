import { ONE_WAY_FEE_PAISE, type BookingDTO, type Quote } from '@valleyride/shared';
import { formatMinus, formatPaise } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Everything a price block shows, all amounts including GST. */
export interface PriceLines {
  days: number; pricePerDayPaise: number;
  tierPct: number; tierOffPaise: number; couponCode: string | null; couponOffPaise: number; feesPaise: number;
  rentPaise: number; taxPaise: number; depositPaise: number;
}

export const linesFromQuote = (q: Quote, couponCode: string | null = null): PriceLines => ({
  days: q.days, pricePerDayPaise: q.pricePerDayInclGstPaise, tierPct: q.tierPct, tierOffPaise: q.tierDiscountInclGstPaise,
  couponCode, couponOffPaise: q.couponDiscountInclGstPaise, feesPaise: q.feesInclGstPaise,
  rentPaise: q.totalPaise, taxPaise: q.taxPaise, depositPaise: q.depositPaise,
});

/** A stored booking keeps tax-exclusive accounting fields; the rider sees the same GST-inclusive lines as the quote. */
export function linesFromBooking(b: BookingDTO, pricePerDayPaise: number): PriceLines {
  const rentPaise = b.totalPaise - b.depositPaise;
  const feesPaise = b.feesPaise > 0 ? ONE_WAY_FEE_PAISE : 0;
  const offPaise = Math.max(0, b.billableDays * pricePerDayPaise + feesPaise - rentPaise);
  const tierOffPaise = Math.min(offPaise, Math.round(b.billableDays * pricePerDayPaise * b.tierPct / 100));
  return {
    days: b.billableDays, pricePerDayPaise, tierPct: b.tierPct, tierOffPaise, couponCode: b.couponCode, couponOffPaise: offPaise - tierOffPaise,
    feesPaise, rentPaise, taxPaise: b.taxPaise, depositPaise: b.depositPaise,
  };
}

/**
 * Rent first, the refundable deposit on its own line (owner's decision 5): the rent is the largest figure, and the
 * amount to pay is shown as rent + deposit, never as one unexplained number.
 */
export function PriceSummary({ p, paid, className }: { p: PriceLines; paid?: boolean; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-2.5 text-base', className)}>
      <div className="flex items-baseline justify-between gap-3">
        <span>Rent · {p.days} {p.days === 1 ? 'day' : 'days'}{p.days > 1 || p.tierOffPaise || p.couponOffPaise ? ` × ${formatPaise(p.pricePerDayPaise)}` : ''}</span>
        <span className="text-[28px] font-medium">{formatPaise(p.rentPaise, true)}</span>
      </div>
      {p.tierOffPaise > 0 && <Row label={`Long-rental discount · ${p.tierPct}%`} value={formatMinus(p.tierOffPaise)} muted />}
      {p.couponOffPaise > 0 && <Row label={`Coupon${p.couponCode ? ` ${p.couponCode}` : ''}`} value={formatMinus(p.couponOffPaise)} muted />}
      {p.feesPaise > 0 && <Row label="One-way fee" value={formatPaise(p.feesPaise, true)} muted />}
      <span className="-mt-1 text-sm text-muted">Includes {formatPaise(p.taxPaise, true)} GST (18%)</span>
      <div className="flex items-baseline justify-between gap-3 rounded-[20px] bg-field px-4 py-3">
        <span><span className="block">Security deposit</span><span className="text-sm text-muted">Refundable · returned after the ride</span></span>
        <span className="text-lg">{formatPaise(p.depositPaise, true)}</span>
      </div>
      <div className="h-px bg-line" />
      <div className="flex items-baseline justify-between gap-3">
        <span><span className="block">{paid ? 'Paid' : 'Pay now'}</span><span className="text-sm text-muted">Rent {formatPaise(p.rentPaise)} + deposit {formatPaise(p.depositPaise)}</span></span>
        <span className="text-xl font-medium">{formatPaise(p.rentPaise + p.depositPaise, true)}</span>
      </div>
    </div>
  );
}

const Row = ({ label, value, muted }: { label: string; value: string; muted?: boolean }) => (
  <div className={cn('flex justify-between gap-3', muted && 'text-[15px]')}><span>{label}</span><span>{value}</span></div>
);
