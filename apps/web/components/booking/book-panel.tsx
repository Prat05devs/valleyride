'use client';

import { DURATION_TIERS, type AvailabilityDTO, type LocationDTO, type Quote, type Tier, type VehicleModelDTO } from '@valleyride/shared';
import { useQuery } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api-client';
import { BIKE_COPY, brandOf, shortName } from '@/lib/bikes';
import { formatPaise } from '@/lib/format';
import { DemandLine } from '@/components/fleet/demand-line';
import { linesFromQuote, PriceSummary } from './price-summary';
import { holdBike } from '@/lib/hold';
import { defaultWindow, istInputToIso, offerReturn, windowError } from '@/lib/when';
import { SUPPORT_PHONE } from '@/lib/legal';

const WHATSAPP = SUPPORT_PHONE;

/** Bike page aside: dates and pickup point, live availability and the exact quote, then a 15-minute hold. */
export function BookPanel({ model, locations }: { model: VehicleModelDTO; locations: LocationDTO[] }) {
  const router = useRouter();
  const params = useSearchParams();
  const d = defaultWindow();
  const [from, setFrom] = useState(params.get('from') ?? d.from);
  const [to, setTo] = useState(params.get('to') ?? d.to);
  const [pickup, setPickup] = useState(params.get('pickup') ?? locations[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  // Coupon: checked here with the quote, before the rider fills in anything. Only a valid code goes on to the hold.
  const [couponInput, setCouponInput] = useState(params.get('coupon') ?? '');
  const [coupon, setCoupon] = useState(params.get('coupon') ?? '');
  const [error, setError] = useState<string | null>(null);
  const dateError = windowError(from, to);
  const valid = !dateError;
  const window = { startAt: valid ? istInputToIso(from) : '', endAt: valid ? istInputToIso(to) : '' };
  const pricing = useQuery({ queryKey: ['pricing'], queryFn: () => api.get<{ tiers: Tier[] }>('/pricing') });
  const fallbackTiers = pricing.data?.tiers ?? DURATION_TIERS;

  const quote = useQuery({
    queryKey: ['quote', model.id, pickup, window.startAt, window.endAt, coupon],
    enabled: valid && !!pickup,
    queryFn: () => api.post<Quote & { couponCode: string | null; couponValid: boolean | null }>('/quotes', { vehicleModelId: model.id, pickupLocationId: pickup, returnLocationId: pickup, ...window, couponCode: coupon || undefined }),
  });
  const free = useQuery({
    queryKey: ['availability', pickup, window.startAt, window.endAt],
    enabled: valid && !!pickup,
    queryFn: () => api.get<AvailabilityDTO[]>(`/availability?${new URLSearchParams({ ...window, pickup })}`),
  });
  const units = free.data?.find((a) => a.model_id === model.id)?.free ?? 0;
  const q = quote.data;
  const tiers = q?.durationTiers ?? fallbackTiers;
  const couponOk = !!coupon && q?.couponValid === true;

  async function book() {
    setBusy(true); setError(null);
    try {
      const id = await holdBike({ modelId: model.id, pickup, returnTo: '', from, to, expectedPayNowPaise: q?.payNowPaise, couponCode: couponOk ? coupon : undefined });
      if (id) router.push(`/checkout/${id}`);
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not hold the bike'); if (e instanceof ApiError && e.code === 'QUOTE_CHANGED') { void quote.refetch(); void free.refetch(); } } finally { setBusy(false); }
  }

  const cell = 'flex min-w-0 flex-col gap-0.5 rounded-3xl bg-field px-[18px] py-3 text-[13px] text-muted';
  const control = 'min-w-0 border-0 bg-transparent text-[15px] text-ink outline-none';
  return (
    <aside aria-label={`Book the ${shortName(model.name)}`} className="flex min-w-0 flex-col gap-[18px] rounded-[40px] bg-surface p-7">
      <div><div className="text-[15px] text-muted">{brandOf(model.name)} · {BIKE_COPY[model.slug]?.tag}</div><h1 className="mt-1 text-[40px] font-normal tracking-[-0.6px]">{shortName(model.name)}<span className="block text-lg tracking-normal text-muted">on rent in Dehradun</span></h1></div>
      <div className="flex items-baseline gap-1.5"><span className="text-4xl font-medium">{formatPaise(model.pricePerDayPaise)}</span><span className="text-base text-muted">/day incl. 18% GST</span></div>
      <div className="grid grid-cols-2 gap-2.5">
        <label className={cell}>Pickup<input type="datetime-local" step={1800} className={control} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className={cell}>Return<input type="datetime-local" step={1800} min={from} className={control} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        {locations.length > 1 ? (
          <label className={`${cell} col-span-2`}>Pickup and return
            <select className={`${control} text-base`} value={pickup} onChange={(e) => setPickup(e.target.value)}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
          </label>
        ) : (
          <div className={`${cell} col-span-2`}>Pickup and return
            <span className={`${control} text-base`}>{locations[0]?.name.replace(/^Dehradun · /, '') ?? 'Dorm Hub'}, Dehradun</span>
          </div>
        )}
      </div>
      {!valid ? <Notice>{dateError}</Notice>
        : free.data && <Notice>{units === 0 ? 'Fully booked on these dates' : units <= 3 ? `Only ${units} left for your dates` : `${units} free on your dates`}{q && q.tierPct > 0 ? ` · ${q.tierPct}% long-rental discount` : ''}</Notice>}
      <DemandLine modelId={model.id} className="-mt-2 px-1" />
      {q && <PriceSummary p={linesFromQuote(q, couponOk ? q.couponCode : null)} />}
      <form className="flex flex-col gap-1.5" onSubmit={(e) => { e.preventDefault(); setCoupon(couponOk ? '' : couponInput.trim().toUpperCase()); if (couponOk) setCouponInput(''); }}>
        <div className="flex h-[52px] items-center gap-2 rounded-full bg-field py-1 pl-5 pr-1">
          <label htmlFor="bp-coupon" className="sr-only">Coupon code</label>
          <input id="bp-coupon" value={couponInput} disabled={couponOk} onChange={(e) => setCouponInput(e.target.value.toUpperCase())} placeholder="Have a coupon code?"
            className="min-w-0 flex-1 border-0 bg-transparent text-[15px] uppercase tracking-[1px] outline-none placeholder:normal-case placeholder:tracking-normal placeholder:text-disabled" />
          <Button type="submit" size="sm" className="h-11" disabled={!couponOk && !couponInput.trim()}>{couponOk ? 'Remove' : 'Check'}</Button>
        </div>
        {coupon && q && (q.couponValid
          ? <span role="status" className="text-sm">{coupon} applied: you save {formatPaise(q.couponDiscountInclGstPaise, true)}.</span>
          : <span role="alert" className="text-sm text-orange-ink">{coupon} isn&apos;t valid or has expired.</span>)}
      </form>
      <div className="flex flex-col gap-2">
        <span className="text-sm text-muted">Riding longer? {[...tiers].reverse().map((t) => `${t.minDays}+ days ${t.pct}% off`).join(' · ')}.</span>
        <div className="flex flex-wrap gap-2">
          {[...tiers].reverse().map((tier) => <button key={tier.minDays} type="button" aria-pressed={!!q && q.tierPct > 0 && q.tierPct === tier.pct} disabled={!from || !istInputToIso(from)} onClick={() => setTo(offerReturn(from, tier.minDays))}
            className={`min-h-10 rounded-full px-3.5 text-[13px] ${q && q.tierPct > 0 && q.tierPct === tier.pct ? 'bg-ink text-surface' : 'bg-field text-ink'}`}>Make it {tier.minDays} days</button>)}
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-orange-ink">{error}</p>}
      {(quote.isError || free.isError) && <div role="alert" className="text-sm text-orange-ink">Could not check the price or availability. <button type="button" className="underline" onClick={() => { void quote.refetch(); void free.refetch(); }}>Try again</button></div>}
      {(quote.isFetching || free.isFetching) && <p role="status" className="m-0 text-sm text-muted">Checking price and availability…</p>}
      <Button size="lg" disabled={!valid || !q || units === 0 || busy || quote.isFetching || free.isFetching || quote.isError || free.isError} onClick={book}>{busy ? 'Holding your bike…' : 'Continue to review'}</Button>
      <span className="text-center text-sm text-muted">{q ? `${q.kmIncluded} km included · ` : ''}Pay online to reserve, or at the desk on the day</span>
      {WHATSAPP && (
        <a href={`https://wa.me/${WHATSAPP.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi Valley Ride, I'd like to ask about the ${shortName(model.name)} from ${from.replace('T', ' ')} to ${to.replace('T', ' ')}.`)}`}
          target="_blank" rel="noreferrer" className="text-center text-[15px] underline">Questions? Ask us on WhatsApp</a>
      )}
    </aside>
  );
}

const Notice = ({ children }: { children: React.ReactNode }) => (
  <div className="flex items-center gap-2.5 rounded-[20px] bg-orange-tint px-4 py-3 text-sm text-orange-ink"><span className="h-2 w-2 shrink-0 rounded-full bg-orange" />{children}</div>
);
