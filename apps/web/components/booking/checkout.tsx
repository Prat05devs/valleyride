'use client';

import { TERMS_VERSION, type AvailabilityDTO, type BookingDTO, type CheckinDTO, type LocationDTO, type PaymentConfig, type VehicleModelDTO } from '@valleyride/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Icon } from '@/components/brand/icon';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api-client';
import { bikePhoto } from '@/lib/bikes';
import { formatDateTime, formatPaise } from '@/lib/format';
import { RentalTerms } from '@/components/legal/rental-terms';
import { ContactEmail } from './contact-email';
import { DocsApprovalNote } from './docs-approval-note';
import { CheckinForm } from '@/components/checkin/checkin-form';
import { linesFromBooking, PriceSummary } from './price-summary';
import { isMockOrder, openCheckout } from '@/lib/razorpay';
import { newIdempotencyKey } from '@/lib/hold';
import { useMe } from '@/lib/use-me';
import { useCountdown } from '@/hooks/use-countdown';
import { pickupIn } from '@/lib/use-catalog';
import { cn } from '@/lib/utils';

type Stage = 'review' | 'confirming' | 'slow';

export function Checkout({ bookingId }: { bookingId: string }) {
  const router = useRouter();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const [stage, setStage] = useState<Stage>('review');
  const [coupon, setCoupon] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Pay online (the only way to reserve ahead) or at the Dorm Hub desk in cash/UPI (owner, 21 December 2026).
  const [method, setMethod] = useState<'online' | 'desk'>('online');
  const [desk, setDesk] = useState<null | 'showing' | 'released'>(null);

  const booking = useQuery({
    queryKey: ['booking', bookingId],
    queryFn: () => api.get<BookingDTO>(`/bookings/${bookingId}`),
    refetchInterval: (q) => ((stage !== 'review' || desk === 'showing') && q.state.data?.status === 'PENDING_PAYMENT' ? 3000 : false),
  });
  const models = useQuery({ queryKey: ['models', 'all'], queryFn: () => api.get<VehicleModelDTO[]>('/vehicle-models?all=1') });
  const locations = useQuery({ queryKey: ['locations'], queryFn: () => api.get<LocationDTO[]>('/locations') });
  // Step 1 (CheckinForm) shares this query: details saved + licence and ID on file = ready to pay.
  const checkin = useQuery({ queryKey: ['checkin', bookingId], queryFn: () => api.get<CheckinDTO>(`/bookings/${bookingId}/checkin`) });
  const b = booking.data;
  const payConfig = useQuery({ queryKey: ['payments-config'], queryFn: () => api.get<PaymentConfig>('/payments/config'), staleTime: 300_000 });
  // Live online payments are off until Razorpay is approved; local and test runs use mock orders.
  const onlineOff = process.env.NODE_ENV === 'production' && payConfig.data?.enabled === false;
  const free = useQuery({
    queryKey: ['availability', b?.pickupLocationId, b?.startAt, b?.endAt], enabled: !!b,
    queryFn: () => api.get<AvailabilityDTO[]>(`/availability?${new URLSearchParams({ startAt: b!.startAt, endAt: b!.endAt, pickup: b!.pickupLocationId })}`),
    refetchInterval: 60_000,
  });
  const hold = useCountdown(b?.status === 'PENDING_PAYMENT' ? b.holdExpiresAt : null);

  useEffect(() => { if (b?.status === 'CONFIRMED') router.replace(`/account/bookings/${b.id}?confirmed=1`); }, [b, router]);
  useEffect(() => { if (stage !== 'confirming') return; const h = setTimeout(() => setStage('slow'), 45_000); return () => clearTimeout(h); }, [stage]);
  useEffect(() => { if (b?.couponCode) setCoupon(b.couponCode); }, [b?.couponCode]);
  useEffect(() => { if (onlineOff) setMethod('desk'); }, [onlineOff]);
  // These screens replace a long page; on a phone the rider would otherwise be left at the footer, below the code.
  useEffect(() => { if (desk || stage !== 'review') window.scrollTo({ top: 0, behavior: 'instant' }); }, [desk, stage]);

  if (booking.error) return <Panel title="Booking not found"><Link href="/book" className="underline">Search again</Link></Panel>;
  if (!b) return <Panel title="Loading…" />;
  const model = models.data?.find((m) => m.id === b.vehicleModelId);
  const pickup = locations.data?.find((l) => l.id === b.pickupLocationId);
  const ret = locations.data?.find((l) => l.id === b.returnLocationId);
  // Before the "hold ended" check: letting the bike go cancels the hold on purpose.
  if (desk === 'released') return (
    <Panel title="Nothing is held for you">
      <p className="text-lg text-muted">We&apos;ve let the {model?.name ?? 'bike'} go. On the day, book on the website at the Dorm Hub desk and pay there in cash or UPI, if a bike is still free then. Online bookings go first.</p>
      <Link href={model ? `/fleet/${model.slug}?pickup=${b.pickupLocationId}&from=${isoToInput(b.startAt)}&to=${isoToInput(b.endAt)}` : '/book'} className="inline-flex h-[50px] items-center rounded-full bg-ink px-6 text-surface">Reserve it online instead</Link>
    </Panel>
  );
  // Once the rider has paid, only the server's status counts: a payment can still confirm after the countdown ends.
  const expired = b.status === 'EXPIRED' || b.status === 'CANCELLED' || (stage === 'review' && b.status === 'PENDING_PAYMENT' && hold.seconds === 0 && !!b.holdExpiresAt);

  if (expired && stage !== 'review') return (
    <Panel title="Your hold ended before the payment arrived">
      <p className="text-lg text-muted">The {model?.name ?? 'bike'} was released when the 15 minutes ran out, so we are refunding the full amount to the UPI or card you paid with. Refunds usually take 5–7 working days.</p>
      <Link href="/book" className="inline-flex h-[50px] items-center rounded-full bg-ink px-6 text-surface">Check availability again</Link>
    </Panel>
  );
  if (expired) return (
    <Panel title="Your hold ended">
      <p className="text-lg text-muted">We keep a bike for 15 minutes while you pay. The time ran out, so the {model?.name ?? 'bike'} was released. Check My bookings for the payment status before trying again.</p>
      <Link href="/book" className="inline-flex h-[50px] items-center rounded-full bg-ink px-6 text-surface">Check availability again</Link>
    </Panel>
  );
  if (stage !== 'review') return (
    <Panel title={stage === 'confirming' ? 'Confirming your payment' : 'Still confirming'}>
      <p className="text-lg text-muted">{stage === 'confirming' ? 'This usually takes a few seconds. Please keep this page open.'
        : 'We are checking the payment status with Razorpay. Your trip will show as Confirmed in My bookings as soon as it arrives.'}</p>
      {stage === 'slow' && <Link href="/account/bookings" className="inline-flex h-[50px] items-center rounded-full bg-ink px-6 text-surface">Go to My bookings</Link>}
    </Panel>
  );

  const freeNow = free.data?.find((x) => x.model_id === b.vehicleModelId)?.free;
  // Desk payment is for riders who are here now; while online payments are off, it is the only way to pay at all.
  const payDeskNow = onlineOff || pickupIn(b.startAt) === 'Pickup today';

  if (desk === 'showing') return (
    <Panel title="Pay at the Dorm Hub desk">
      <p className="m-0 text-lg text-muted">Show this to the desk and pay in cash or UPI. Your bike is held until the timer ends; this page moves on by itself once they record your payment.</p>
      <div className="flex w-full flex-wrap items-center justify-between gap-4 rounded-[28px] bg-ink p-6 text-surface">
        <span><span className="block text-sm text-white/70">Booking code</span><span className="text-[44px] font-medium tracking-[2px]">{b.code}</span></span>
        <span className="text-right"><span className="block text-sm text-white/70">To pay</span><span className="text-[28px] font-medium">{formatPaise(b.totalPaise, true)}</span><span className="block text-sm text-white/70">rent {formatPaise(b.totalPaise - b.depositPaise, true)} + deposit {formatPaise(b.depositPaise, true)}</span></span>
      </div>
      <div role="status" className="inline-flex h-12 items-center gap-2.5 rounded-full bg-orange-tint px-5 text-[15px] text-orange-ink"><Icon name="timer" size={20} />Held for <span className="font-medium">{hold.text}</span></div>
      {!onlineOff && <Button variant="field" onClick={() => setDesk(null)}>Pay online instead</Button>}
    </Panel>
  );

  const orderId = b.pendingOrderId ?? '';
  const detailsDone = !!checkin.data?.details;
  const docsMissing = (checkin.data?.missing ?? []).filter((m) => m !== 'DETAILS');
  const emailDone = !!me?.email;
  const ready = detailsDone && docsMissing.length === 0 && emailDone && agreed;
  const blocker = !emailDone ? 'Save your email (step 1) to pay.' : !detailsDone ? 'Fill in your details (step 1) to pay.' : docsMissing.length ? 'Add your driving licence and ID (step 1) to pay.' : !agreed ? 'Accept the rental terms (step 3) to pay.' : null;

  async function applyCoupon(code: string | null) {
    setBusy('coupon'); setError(null);
    try {
      await api.post(`/bookings/${bookingId}/coupon`, { code }, { idempotencyKey: newIdempotencyKey() });
      if (!code) setCoupon('');
      await qc.invalidateQueries({ queryKey: ['booking', bookingId] });
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not apply the coupon'); } finally { setBusy(null); }
  }

  async function pay(mockOutcome?: 'captured' | 'failed') {
    setBusy(mockOutcome ?? 'pay'); setError(null);
    try {
      await acceptTermsIfNeeded();
      // The website holds without a payment order; it is made here, after the details and documents check.
      const order = orderId || (await api.post<{ razorpayOrderId: string }>(`/bookings/${bookingId}/order`)).razorpayOrderId;
      if (!orderId) await qc.invalidateQueries({ queryKey: ['booking', bookingId] });
      if (isMockOrder(order)) {
        await api.post('/dev/payments/simulate', { orderId: order, outcome: mockOutcome ?? 'captured' });
        if (mockOutcome === 'failed') setError('The test payment was declined. Your bike is still held, so you can try again.');
        else setStage('confirming');
        return;
      }
      await openCheckout({
        orderId: order, amountPaise: b!.totalPaise, bookingCode: b!.code, phone: me?.phone, name: checkin.data?.details?.fullName ?? me?.fullName ?? undefined, email: me?.email ?? undefined,
        onPaid: (r) => { setStage('confirming'); api.post('/payments/verify', r).then(() => qc.invalidateQueries({ queryKey: ['booking', bookingId] })).catch(() => { /* the webhook still confirms */ }); },
        onFailed: (r) => setError(`${r} Your bike is still held, so you can try again.`),
      });
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'PAYMENTS_UNAVAILABLE'
        ? 'Online payment is not switched on yet. Your details are saved; you can pay in cash or UPI at the Dorm Hub desk.'
        : e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Could not start the payment');
    }
    finally { setBusy(null); }
  }

  async function acceptTermsIfNeeded() {
    if (b!.termsVersion !== TERMS_VERSION) {
      await api.post(`/bookings/${bookingId}/terms`, { termsVersion: TERMS_VERSION });
      await qc.invalidateQueries({ queryKey: ['booking', bookingId] });
    }
  }
  /** Pickup today: keep the hold and show the code; the desk records the cash or UPI and the booking confirms. */
  async function payAtDesk() {
    setBusy('desk'); setError(null);
    try { await acceptTermsIfNeeded(); setDesk('showing'); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Something went wrong'); } finally { setBusy(null); }
  }
  /** A later day: nothing is reserved for desk payment, so the bike goes back for online riders. */
  async function releaseForDesk() {
    setBusy('release'); setError(null);
    try { await api.post(`/bookings/${bookingId}/cancel`, {}, { idempotencyKey: newIdempotencyKey() }); setDesk('released'); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not release the bike'); } finally { setBusy(null); }
  }

  const step = (n: number, title: string) => (
    <div className="flex items-center gap-3"><span className="flex h-9 w-9 items-center justify-center rounded-full bg-ink text-[15px] text-surface">{n}</span><h2 className="m-0 text-2xl font-normal">{title}</h2></div>
  );

  return (
    <main className="mx-auto flex max-w-[1280px] flex-col gap-5 px-4 pt-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="m-0 text-[44px] font-normal tracking-[-0.7px]">Review &amp; pay</h1>
        <div role="status" className="inline-flex h-12 items-center gap-2.5 rounded-full bg-orange-tint px-5 text-[15px] text-orange-ink"><Icon name="timer" size={20} />Bike held for <span className="font-medium">{hold.text}</span></div>
      </div>
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-4">
          <section className="flex flex-col gap-4 rounded-sheet bg-surface p-7">
            {step(1, 'Your details')}
            <span className="text-[15px] text-muted">These go on your rental slip. Saved once, they are filled in for your next rental.</span>
            {/* Documents first, beside the form: a licence is required for every rental (self-drive). */}
            {me && <ContactEmail me={me} />}
            {checkin.data && (docsMissing.length === 0
              ? !checkin.data.documentsApproved ? <DocsApprovalNote /> : <div className="flex items-center gap-3 rounded-[22px] bg-field p-4 text-[15px]"><Icon name="check" />Your driving licence and ID are approved. Bring the original licence to the desk.</div>
              : <Link href={`/account/documents?next=${encodeURIComponent(`/checkout/${bookingId}`)}`} className="flex items-center gap-3 rounded-[22px] bg-orange-tint p-4 text-[15px] text-orange-ink"><Icon name="idcard" />
                  <span>Before you pay, add {docsMissing.map((m) => (m === 'DL' ? 'your driving licence' : 'an ID (Aadhaar photo or passport)')).join(' and ')}. A driving licence is required to rent any bike or scooter. <span className="underline">Add now</span></span></Link>)}
            {detailsDone && <span role="status" className="flex items-center gap-2 text-[15px]"><Icon name="check" size={18} />Details saved</span>}
          </section>
          {me && <CheckinForm bookingId={bookingId} mobile={me.phone} submitLabel="Save and continue" docsNext={`/checkout/${bookingId}`} onSaved={() => void qc.invalidateQueries({ queryKey: ['booking', bookingId] })} />}
          <section className="flex flex-col gap-3.5 rounded-sheet bg-surface p-7">
            {step(2, 'Coupon')}
            <div className="flex h-[58px] max-w-[520px] items-center gap-2.5 rounded-full bg-field py-1.5 pl-5 pr-1.5">
              <label htmlFor="coupon" className="sr-only">Coupon code</label>
              <input id="coupon" value={coupon} onChange={(e) => setCoupon(e.target.value.toUpperCase())} disabled={!!b.couponCode} placeholder="Enter a code"
                className="min-w-0 flex-1 border-0 bg-transparent text-base uppercase tracking-[1px] outline-none placeholder:normal-case placeholder:tracking-normal placeholder:text-disabled" />
              <Button size="sm" className="h-[46px]" disabled={busy === 'coupon' || (!b.couponCode && !coupon.trim())}
                onClick={() => applyCoupon(b.couponCode ? null : coupon.trim())}>{b.couponCode ? 'Remove' : 'Apply'}</Button>
            </div>
          </section>
          <section className="flex flex-col gap-3.5 rounded-sheet bg-surface p-7">
            {step(3, 'Rental terms')}
            <RentalTerms compact />
            <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-[18px] bg-field px-4 py-3 text-base">
              <input type="checkbox" checked={agreed} onChange={() => setAgreed(!agreed)} className="h-[22px] w-[22px] flex-none accent-ink" />
              I have read and accept the rental terms. They will be printed on my rental slip.
            </label>
          </section>
        </div>

        <aside aria-label="Order summary" className="flex min-w-0 flex-[1_1_380px] flex-col gap-4 rounded-[36px] bg-surface p-7">
          <div className="flex items-center gap-3.5">
            <span className="flex h-[84px] w-[120px] flex-none items-center justify-center rounded-[22px] bg-field">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {model && <img src={bikePhoto(model)} alt={model.name} className="h-[72px] w-[104px] object-contain" />}
            </span>
            <span><span className="block text-[19px]">{model?.name}</span><span className="text-sm text-muted">{formatDateTime(b.startAt)} → {formatDateTime(b.endAt)} · {pickup?.name}{ret && ret.id !== pickup?.id ? ` → ${ret.name}` : ''}</span></span>
          </div>
          <div className="h-px bg-line" />
          {model && <PriceSummary p={linesFromBooking(b, model.pricePerDayPaise)} />}
          {error && <p role="alert" className="rounded-[20px] bg-orange-tint px-4 py-3 text-sm text-orange-ink">{error}</p>}
          <div role="radiogroup" aria-label="How do you want to pay?" className="flex flex-col gap-2">
            <PayChoice on={method === 'online'} disabled={onlineOff} onClick={() => setMethod('online')} title="Pay online now"
              text={onlineOff ? 'Opening soon. For now, pay at the desk.' : 'Your bike is reserved for you. UPI, cards or net banking.'} badge={onlineOff ? undefined : 'Reserves your bike'} />
            <PayChoice on={method === 'desk'} onClick={() => setMethod('desk')} title="Pay at the Dorm Hub desk"
              text={payDeskNow ? 'Cash or UPI, now at the desk. We hold the bike only for the time shown above.' : 'Cash or UPI on the day. Not reserved: online bookings go first.'} />
          </div>
          {checkin.data && docsMissing.length === 0 && !checkin.data.documentsApproved && <DocsApprovalNote className="text-sm" />}
          {freeNow !== undefined && freeNow <= 3 && (
            <p className="m-0 flex items-center gap-2.5 rounded-[20px] bg-orange-tint px-4 py-3 text-sm text-orange-ink"><span className="h-2 w-2 shrink-0 rounded-full bg-orange" />
              {freeNow === 0 ? 'You are holding the last one for these dates.' : `Only ${freeNow} more free for these dates.`}</p>
          )}
          {method === 'online' && !onlineOff && (isMockOrder(orderId) ? (
            <div className="flex flex-col gap-2.5 rounded-3xl bg-field p-4">
              <span className="text-sm text-muted">Test mode: Razorpay keys aren&apos;t set, so these run the same capture code as the webhook.</span>
              <Button size="lg" disabled={!!busy || !ready} onClick={() => pay('captured')}>{busy === 'captured' ? 'Paying…' : `Pay ${formatPaise(b.totalPaise, true)} (test)`}</Button>
              <Button variant="secondary" disabled={!!busy} onClick={() => pay('failed')}>Simulate a declined payment</Button>
            </div>
          ) : (
            <Button size="lg" disabled={!!busy || !ready} onClick={() => pay()}>{busy === 'pay' ? 'Opening Razorpay…' : `Pay ${formatPaise(b.totalPaise, true)}`}</Button>
          ))}
          {method === 'desk' && (payDeskNow
            ? <Button size="lg" disabled={!!busy || !ready} onClick={payAtDesk}>{busy === 'desk' ? 'One moment…' : "I'm paying at the desk now"}</Button>
            : <Button size="lg" variant="field" disabled={!!busy} onClick={releaseForDesk}>{busy === 'release' ? 'Letting it go…' : "I'll pay at the desk on the day"}</Button>)}
          {blocker && !(method === 'desk' && !payDeskNow) && <span className="text-center text-sm text-muted">{blocker.replace(' to pay.', method === 'desk' ? ' first.' : ' to pay.')}</span>}
          <span className="flex items-center justify-center gap-1.5 text-sm text-muted"><Icon name="lock" size={16} />{method === 'desk' ? 'Your details and slip are ready before you reach the desk' : 'Secure payment via Razorpay · UPI, cards, net banking'}</span>
        </aside>
      </div>
    </main>
  );
}

function Panel({ title, children }: { title: string; children?: React.ReactNode }) {
  return <main className="mx-auto max-w-[720px] px-4 pt-10 sm:px-6"><div className="flex flex-col items-start gap-4 rounded-[36px] bg-surface p-8"><h1 className="m-0 text-4xl font-normal">{title}</h1>{children}</div></main>;
}

function PayChoice({ on, disabled, onClick, title, text, badge }: { on: boolean; disabled?: boolean; onClick: () => void; title: string; text: string; badge?: string }) {
  return (
    <button type="button" role="radio" aria-checked={on} disabled={disabled} onClick={onClick}
      className={cn('flex items-start gap-3 rounded-[22px] border-2 p-4 text-left disabled:opacity-50', on ? 'border-ink bg-surface' : 'border-transparent bg-field')}>
      <span className={cn('mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full border-2', on ? 'border-ink' : 'border-disabled')}>{on && <span className="h-2.5 w-2.5 rounded-full bg-ink" />}</span>
      <span className="min-w-0 flex-1"><span className="flex flex-wrap items-center gap-2 text-[16px]">{title}{badge && <span className="rounded-full bg-orange-tint px-2.5 py-0.5 text-[12px] text-orange-ink">{badge}</span>}</span><span className="text-sm text-muted">{text}</span></span>
    </button>
  );
}

const isoToInput = (iso: string) => new Date(Date.parse(iso) + 5.5 * 3_600_000).toISOString().slice(0, 16);
