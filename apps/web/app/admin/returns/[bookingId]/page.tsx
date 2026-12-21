'use client';

import { describeLate, PAPER_LABEL, returnCharges, SLIP_RULES, type CheckinDTO } from '@valleyride/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useState } from 'react';
import { ConditionVideoFile } from '@/components/admin/condition-video-file';
import { ConditionVideoPanel } from '@/components/admin/condition-video-panel';
import { PhotoSlots, type Shot } from '@/components/admin/photo-slots';
import { Panel } from '@/components/admin/ui';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { useAdminBooking } from '@/lib/admin';
import { api, ApiError } from '@/lib/api-client';
import { newIdempotencyKey } from '@/lib/hold';
import { shortName } from '@/lib/bikes';
import { formatDateTime, formatMinus, formatPaise, formatTime } from '@/lib/format';
import type { HandoverView } from '@/lib/pickup';

const CLOSE_UPS = ['New mark 1', 'New mark 2', 'New mark 3', 'New mark 4'];

/**
 * Return at the desk: the rider's return video is checked, readings, helmets and papers are counted, and
 * the same charge maths as the API (packages/shared returnCharges, slip rule D2) settles the deposit.
 */
export default function ReturnPage({ params }: { params: Promise<{ bookingId: string }> }) {
  const { bookingId } = use(params);
  const router = useRouter();
  const qc = useQueryClient();
  const { data: b } = useAdminBooking(bookingId);
  const hv = useQuery({ queryKey: ['handover', bookingId], queryFn: () => api.get<HandoverView>(`/bookings/${bookingId}/handover`), refetchInterval: 4000 });
  const checkin = useQuery({ queryKey: ['checkin', bookingId], queryFn: () => api.get<CheckinDTO>(`/bookings/${bookingId}/checkin`) });
  const [odo, setOdo] = useState('');
  const [damage, setDamage] = useState('');
  const [notes, setNotes] = useState('');
  const [noNewDamage, setNoNewDamage] = useState(true);
  const [helmetsBack, setHelmetsBack] = useState<string | null>(null);
  const [papersBack, setPapersBack] = useState(true);
  const [papersCharge, setPapersCharge] = useState('');
  const [refundMethod, setRefundMethod] = useState<'CASH' | 'UPI'>('CASH');
  const [handedBack, setHandedBack] = useState(false);
  const [shots, setShots] = useState<Shot[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => new Date());
  const [key] = useState(newIdempotencyKey); // a double click completes the return once
  if (!b || !hv.data) return <Panel>Loading…</Panel>;
  const pickup = hv.data.pickup;
  if (b.status !== 'ONGOING' || !pickup) return <Panel title={`${b.code} is not on a ride`}><Link href={`/admin/bookings/${b.id}`} className="underline">Open the booking</Link></Panel>;

  const issued = pickup.helmets ?? 0;
  const helmetsReturned = helmetsBack === null ? issued : Number(helmetsBack);
  const hadPapers = pickup.papers.length > 0;
  const odometerEnd = odo === '' ? pickup.odometerKm : Number(odo);
  const damagePaise = Math.round(Number(damage || 0) * 100);
  const papersMissing = hadPapers && !papersBack;
  const papersChargePaise = papersMissing ? Math.round(Number(papersCharge || 0) * 100) : 0;
  const c = returnCharges(
    { kmIncluded: b.kmIncluded, endAt: b.endAt, depositPaise: b.depositPaise },
    { extraKmPaise: b.model.extraKmPaise, pricePerDayPaise: b.model.pricePerDayPaise },
    { odometerStartKm: pickup.odometerKm, odometerEndKm: odometerEnd, returnedAt: now, damagePaise, helmetsIssued: issued, helmetsReturned, papersReturned: hadPapers ? papersBack : undefined, papersChargePaise },
  );
  const late = describeLate(c);
  const videoOk = hv.data.video.return.status === 'CONFIRMED';
  const invalid = odometerEnd < pickup.odometerKm || (!noNewDamage && !notes.trim()) || !videoOk || (papersMissing && papersCharge === '') || (c.refundPaise > 0 && !handedBack);

  async function complete() {
    setBusy(true); setError(null);
    try {
      await api.post(`/admin/bookings/${bookingId}/return`, {
        odometerKm: odometerEnd, damagePaise, returnedAt: now.toISOString(), photos: shots.map(({ key, label }) => ({ key, label })),
        damageNotes: noNewDamage ? (notes.trim() || undefined) : notes.trim(), helmetsReturned, papersReturned: hadPapers ? papersBack : true, papersChargePaise, refundMethod,
      }, { idempotencyKey: key });
      qc.invalidateQueries({ queryKey: ['admin'] });
      router.push(`/admin/bookings/${bookingId}`);
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not complete the return'); setBusy(false); }
  }

  return (
    <>
      <div><span className="text-sm text-muted">Return · {b.code} · due {formatDateTime(b.endAt)} · returning {formatTime(now)}</span><h1 className="mt-0.5 text-[34px] font-normal tracking-[-0.4px]">{b.customer.name ?? b.customer.phone} · {shortName(b.model.name)} · {b.vehicle.registrationNo}</h1></div>
      <ConditionVideoPanel bookingId={bookingId} type="RETURN" video={hv.data.video.return} code={b.code} riderWhatsapp={checkin.data?.details?.whatsappPhone ?? b.customer.phone} onChange={() => void hv.refetch()} />
      <Panel title="Compare with pickup">
        <p className="m-0 text-[15px] text-muted">At pickup: {pickup.odometerKm.toLocaleString('en-IN')} km · {issued} helmet(s) · papers {hadPapers ? pickup.papers.map((p) => PAPER_LABEL[p]).join(', ') : 'none'}{pickup.damageNotes ? ` · marks: ${pickup.damageNotes.replace(/\n/g, '; ')}` : ''}. Compare with the pickup video{hv.data.video.pickup.file ? '' : ' in the WhatsApp chat'}.</p>
        <ConditionVideoFile bookingId={bookingId} type="PICKUP" video={hv.data.video.pickup} />
        {pickup.photos.length > 0 && (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))] gap-2 rounded-3xl bg-field p-2.5">
            {pickup.photos.map((p) => (
              <div key={p.url} className="relative h-28 overflow-hidden rounded-[18px] bg-surface">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.url} alt={`${p.label} at pickup`} className="h-full w-full object-cover" />
                <span className="absolute bottom-2 left-2 rounded-full bg-white/90 px-2.5 py-1 text-[13px]">{p.label}</span>
              </div>
            ))}
          </div>
        )}
        <label className="flex min-h-12 items-center gap-3 rounded-[18px] bg-field px-3.5 text-[15px]"><input type="checkbox" checked={noNewDamage} onChange={() => setNoNewDamage(!noNewDamage)} className="h-[22px] w-[22px] accent-ink" />No new damage beyond what was noted at pickup</label>
        <label className="label">{noNewDamage ? 'Notes (optional)' : 'Describe the new damage'}<Input value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        {!noNewDamage && <PhotoSlots bookingId={bookingId} labels={CLOSE_UPS} value={shots} onChange={setShots} />}
      </Panel>
      <div className="flex flex-wrap items-stretch gap-4">
        <Panel title="Readings and kit" className="flex-[1_1_320px]">
          <label className="label">Odometer at return (km) · pickup was {pickup.odometerKm.toLocaleString('en-IN')}<Input inputMode="numeric" value={odo} placeholder={String(pickup.odometerKm)} onChange={(e) => setOdo(e.target.value.replace(/\D/g, ''))} /></label>
          {issued > 0 && <label className="label">Helmets returned (of {issued})<Select value={String(helmetsReturned)} onChange={(e) => setHelmetsBack(e.target.value)}>{Array.from({ length: issued + 1 }, (_, i) => <option key={i}>{issued - i}</option>)}</Select></label>}
          {hadPapers && <label className="flex min-h-12 items-center gap-3 rounded-[18px] bg-field px-3.5 text-[15px]"><input type="checkbox" checked={papersBack} onChange={() => setPapersBack(!papersBack)} className="h-[22px] w-[22px] accent-ink" />All papers returned ({pickup.papers.map((p) => PAPER_LABEL[p]).join(', ')})</label>}
          {papersMissing && <label className="label">Charge for the missing papers (₹), as agreed with the owner<Input inputMode="decimal" value={papersCharge} onChange={(e) => setPapersCharge(e.target.value.replace(/[^\d.]/g, ''))} placeholder="Enter the amount, or 0" /></label>}
          <label className="label">Damage charge (₹)<Input inputMode="decimal" value={damage} onChange={(e) => setDamage(e.target.value.replace(/[^\d.]/g, ''))} placeholder="0" /></label>
          <p className="m-0 text-sm text-muted">Late return is worked out automatically: free until 9:00 PM on the return day, {formatPaise(SLIP_RULES.lateFeePaise)} after 9:00 PM, and the day rate for each later day (incl. GST).</p>
        </Panel>
        <section aria-live="polite" className="flex flex-[1_1_320px] flex-col gap-3 rounded-sheet bg-dark p-6 text-base text-surface">
          <h2 className="m-0 text-xl font-normal">Deposit</h2>
          <Row k="Ridden" v={`${c.kmRidden.toLocaleString('en-IN')} km of ${b.kmIncluded} included`} />
          <Row k={`Extra km ${c.extraKm} × ${formatPaise(b.model.extraKmPaise)} incl. GST`} v={formatMinus(c.extraKmPaise + c.extraKmTaxPaise)} />
          <Row k={`Late return${late ? ` · ${late}` : ''}`} v={formatMinus(c.lateFeePaise + c.lateFeeTaxPaise)} />
          {c.helmetsMissing > 0 && <Row k={`Helmets missing × ${c.helmetsMissing}`} v={formatMinus(c.helmetsPaise)} />}
          {papersMissing && <Row k="Papers missing" v={formatMinus(c.papersPaise)} />}
          <Row k="Damage" v={formatMinus(c.damagePaise)} />
          <div className="h-px bg-white/[0.18]" />
          <Row k="Deposit held" v={formatPaise(b.depositPaise, true)} />
          <div className="flex items-baseline justify-between"><span>Give back to the rider</span><span className="text-[30px] font-medium">{formatPaise(c.refundPaise, true)}</span></div>
          {c.owedPaise > 0 && <span className="text-sm text-[#F9B98A]">Charges exceed the deposit. Collect {formatPaise(c.owedPaise, true)} from the customer.</span>}
          {c.refundPaise > 0 && (
            <div className="mt-auto flex flex-col gap-2.5 rounded-3xl bg-white/[0.08] p-4">
              <span className="text-sm text-white/80">The deposit is handed back here at the desk, however the rider paid. Nothing is sent through Razorpay.</span>
              <div role="radiogroup" aria-label="How was the deposit handed back?" className="grid grid-cols-2 gap-1.5 rounded-full bg-white/[0.1] p-1">
                {(['CASH', 'UPI'] as const).map((m) => (
                  <button key={m} type="button" role="radio" aria-checked={refundMethod === m} onClick={() => setRefundMethod(m)}
                    className={`h-11 rounded-full text-[15px] ${refundMethod === m ? 'bg-surface text-ink' : 'text-surface'}`}>{m === 'CASH' ? 'Cash' : 'UPI'}</button>
                ))}
              </div>
              <label className="flex min-h-12 items-center gap-3 text-[15px]"><input type="checkbox" checked={handedBack} onChange={() => setHandedBack(!handedBack)} className="h-[22px] w-[22px] flex-none accent-orange" />
                {formatPaise(c.refundPaise, true)} given to the rider {refundMethod === 'UPI' ? 'by UPI' : 'in cash'}</label>
            </div>
          )}
        </section>
      </div>
      {odometerEnd < pickup.odometerKm && <p className="m-0 text-sm text-orange-ink">The odometer can&apos;t be below the pickup reading.</p>}
      {!videoOk && <p className="m-0 text-sm text-orange-ink">Check the rider&apos;s return video first (or mark it recorded by staff).</p>}
      {error && <p role="alert" className="m-0 rounded-[20px] bg-orange-tint px-4 py-3 text-sm text-orange-ink">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2.5">
        <Link href={`/admin/bookings/${b.id}`} className="inline-flex h-14 items-center rounded-full bg-surface px-[22px]">Back to booking</Link>
        <Button size="lg" className="h-14" disabled={invalid || busy || odo === ''} onClick={complete}>{busy ? 'Completing…' : 'Complete return'}</Button>
      </div>
    </>
  );
}

const Row = ({ k, v }: { k: string; v: string }) => <div className="flex justify-between gap-3"><span className="text-white/80">{k}</span><span>{v}</span></div>;
