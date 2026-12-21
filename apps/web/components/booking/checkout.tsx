'use client';

import { TERMS_VERSION, type BookingDTO, type CheckinDTO, type LocationDTO, type VehicleModelDTO } from '@valleyride/shared';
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
import { CheckinForm } from '@/components/checkin/checkin-form';
import { linesFromBooking, PriceSummary } from './price-summary';
import { isMockOrder, openCheckout } from '@/lib/razorpay';
import { newIdempotencyKey } from '@/lib/hold';
import { useMe } from '@/lib/use-me';
import { useCountdown } from '@/hooks/use-countdown';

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

  const booking = useQuery({
    queryKey: ['booking', bookingId],
    queryFn: () => api.get<BookingDTO>(`/bookings/${bookingId}`),
    refetchInterval: (q) => (stage !== 'review' && q.state.data?.status === 'PENDING_PAYMENT' ? 2000 : false),
  });
  const models = useQuery({ queryKey: ['models', 'all'], queryFn: () => api.get<VehicleModelDTO[]>('/vehicle-models?all=1') });
  const locations = useQuery({ queryKey: ['locations'], queryFn: () => api.get<LocationDTO[]>('/locations') });
  // Step 1 (CheckinForm) shares this query: details saved + licence and ID on file = ready to pay.
  const checkin = useQuery({ queryKey: ['checkin', bookingId], queryFn: () => api.get<CheckinDTO>(`/bookings/${bookingId}/checkin`) });
  const b = booking.data;
  const hold = useCountdown(b?.status === 'PENDING_PAYMENT' ? b.holdExpiresAt : null);

  useEffect(() => { if (b?.status === 'CONFIRMED') router.replace(`/account/bookings/${b.id}?confirmed=1`); }, [b, router]);
  useEffect(() => { if (stage !== 'confirming') return; const h = setTimeout(() => setStage('slow'), 45_000); return () => clearTimeout(h); }, [stage]);
  useEffect(() => { if (b?.couponCode) setCoupon(b.couponCode); }, [b?.couponCode]);

  if (booking.error) return <Panel title="Booking not found"><Link href="/book" className="underline">Search again</Link></Panel>;
  if (!b) return <Panel title="Loading…" />;
  const model = models.data?.find((m) => m.id === b.vehicleModelId);
  const pickup = locations.data?.find((l) => l.id === b.pickupLocationId);
  const ret = locations.data?.find((l) => l.id === b.returnLocationId);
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

  const orderId = b.pendingOrderId ?? '';
  const detailsDone = !!checkin.data?.details;
  const docsMissing = (checkin.data?.missing ?? []).filter((m) => m !== 'DETAILS');
  const ready = detailsDone && docsMissing.length === 0 && agreed;
  const blocker = !detailsDone ? 'Fill in your details (step 1) to pay.' : docsMissing.length ? 'Add your driving licence and ID (step 1) to pay.' : !agreed ? 'Accept the rental terms (step 3) to pay.' : null;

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
      if (b!.termsVersion !== TERMS_VERSION) {
        await api.post(`/bookings/${bookingId}/terms`, { termsVersion: TERMS_VERSION });
        await qc.invalidateQueries({ queryKey: ['booking', bookingId] });
      }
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
        ? 'Online payment is not switched on yet. Your details are saved; please message us on WhatsApp to confirm this booking.'
        : e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Could not start the payment');
    }
    finally { setBusy(null); }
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
            {checkin.data && (docsMissing.length === 0
              ? <div className="flex items-center gap-3 rounded-[22px] bg-field p-4 text-[15px]"><Icon name="check" />Your driving licence and ID are on file. Bring the original licence to the desk.</div>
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
          {isMockOrder(orderId) ? (
            <div className="flex flex-col gap-2.5 rounded-3xl bg-field p-4">
              <span className="text-sm text-muted">Test mode: Razorpay keys aren&apos;t set, so these run the same capture code as the webhook.</span>
              <Button size="lg" disabled={!!busy || !ready} onClick={() => pay('captured')}>{busy === 'captured' ? 'Paying…' : `Pay ${formatPaise(b.totalPaise, true)} (test)`}</Button>
              <Button variant="secondary" disabled={!!busy} onClick={() => pay('failed')}>Simulate a declined payment</Button>
            </div>
          ) : (
            <Button size="lg" disabled={!!busy || !ready} onClick={() => pay()}>{busy === 'pay' ? 'Opening Razorpay…' : `Pay ${formatPaise(b.totalPaise, true)}`}</Button>
          )}
          {blocker && <span className="text-center text-sm text-muted">{blocker}</span>}
          <span className="flex items-center justify-center gap-1.5 text-sm text-muted"><Icon name="lock" size={16} />Secure payment via Razorpay · UPI, cards, net banking</span>
        </aside>
      </div>
    </main>
  );
}

function Panel({ title, children }: { title: string; children?: React.ReactNode }) {
  return <main className="mx-auto max-w-[720px] px-4 pt-10 sm:px-6"><div className="flex flex-col items-start gap-4 rounded-[36px] bg-surface p-8"><h1 className="m-0 text-4xl font-normal">{title}</h1>{children}</div></main>;
}
