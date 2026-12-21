'use client';

import { PAPER_LABEL, VIDEO_KEEP_DAYS, type BookingDTO } from '@valleyride/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { use, useState } from 'react';
import { Icon } from '@/components/brand/icon';
import { ConditionVideoUpload } from '@/components/condition-video-upload';
import { RentalTerms } from '@/components/legal/rental-terms';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, API_URL, ApiError } from '@/lib/api-client';
import { formatDateTime, formatPaise } from '@/lib/format';
import { conditionVideoLink, type HandoverView } from '@/lib/pickup';
import { useCatalog } from '@/lib/use-catalog';
import { cn } from '@/lib/utils';

/**
 * Pickup at the Dorm Hub desk, on the rider's phone: (1) record and upload a walk-around video (or send it on
 * WhatsApp); the desk confirms it and this page updates by itself; (2) read the slip and sign with the account
 * password. Design §7 and §8.3.
 */
export default function PickupPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const qc = useQueryClient();
  const { model } = useCatalog();
  const booking = useQuery({ queryKey: ['booking', id], queryFn: () => api.get<BookingDTO>(`/bookings/${id}`) });
  const hv = useQuery({
    queryKey: ['handover', id], queryFn: () => api.get<HandoverView>(`/bookings/${id}/handover`),
    refetchInterval: (q) => (q.state.data?.readiness.signature === 'SIGNED' ? false : 4000),
  });
  const [agreed, setAgreed] = useState(false);
  const [password, setPassword] = useState('');
  const [mark, setMark] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const b = booking.data, h = hv.data;
  if (!b || !h) return <div className="rounded-sheet bg-surface p-8">Loading…</div>;
  const m = model(b.vehicleModelId);
  const bike = m?.name ?? 'Bike';
  const p = h.pickup;
  const video = h.video.pickup;
  const uploaded = video.status === 'WAITING' && !!video.file?.available;
  const signed = h.readiness.signature === 'SIGNED' || b.status !== 'CONFIRMED';

  async function sign() {
    setBusy('sign'); setError(null);
    try {
      await api.post(`/bookings/${id}/start`, { acceptedTerms: true, termsVersion: h!.termsVersion, password });
      setPassword('');
      await Promise.all([qc.invalidateQueries({ queryKey: ['booking', id] }), qc.invalidateQueries({ queryKey: ['handover', id] })]);
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not sign'); } finally { setBusy(null); }
  }
  async function report() {
    setBusy('mark'); setError(null);
    try { await api.post(`/bookings/${id}/handover/report`, { note: mark.trim() }); setMark(''); await hv.refetch(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not send'); } finally { setBusy(null); }
  }

  return (
    <div className="flex flex-col gap-5">
      <Link href={`/account/bookings/${id}`} className="inline-flex h-11 items-center gap-2 self-start text-[15px]"><Icon name="back" size={18} />Booking {b.code}</Link>
      <h1 className="m-0 text-[40px] font-normal tracking-[-0.5px]">Pickup · {bike}{h.registrationNo ? ` · ${h.registrationNo}` : ''}</h1>

      {signed ? (
        <section className="flex flex-col items-start gap-4 rounded-sheet bg-ink p-7 text-surface">
          <span className="flex items-center gap-3 text-2xl"><span className="flex h-10 w-10 items-center justify-center rounded-full bg-orange text-ink"><Icon name="check" strokeWidth={2} /></span>Signed. Your ride has started.</span>
          <span className="text-white/80">Return by {formatDateTime(b.endAt)} to the Dorm Hub desk. Ride safe!</span>
          <a href={`${API_URL}/api/v1/bookings/${id}/slip.pdf`} className="inline-flex h-12 items-center gap-2 rounded-full bg-surface px-6 text-ink"><Icon name="download" size={18} />Download your rental slip</a>
        </section>
      ) : !p ? (
        <section className="flex flex-col gap-3 rounded-sheet bg-surface p-7">
          <h2 className="m-0 text-2xl font-normal">Waiting for the desk</h2>
          <p className="m-0 text-lg text-muted">At the Dorm Hub desk, show your original driving licence. Our team allots your bike (a minute or two) and this page moves on to the video by itself: keep it open.</p>
          <Pulse>Waiting for your bike to be allotted</Pulse>
        </section>
      ) : (
        <>
          <Step n={1} title="Condition video" done={video.status === 'CONFIRMED'}>
            {video.status === 'CONFIRMED' ? (
              <p role="status" className="m-0 flex items-center gap-2.5 text-lg"><Icon name="check" />Condition video received by our team{video.confirmedBy ? ` (checked by ${video.confirmedBy})` : ''}.</p>
            ) : (
              <>
                <p className="m-0 text-[17px] leading-[1.5]">Record a 30–60 second video walking around the bike, <strong className="font-medium">starting at the number plate</strong>. Show all four sides, then yourself with the bike.</p>
                {video.status === 'RESEND' && <p role="alert" className="m-0 rounded-[20px] bg-orange-tint px-4 py-3 text-orange-ink">Please send it again: {video.note}.</p>}
                {uploaded && <p role="status" className="m-0 flex items-center gap-2.5 text-lg"><Icon name="check" />Video uploaded.</p>}
                <ConditionVideoUpload bookingId={id} type="PICKUP" again={uploaded} onDone={() => void hv.refetch()} />
                {uploaded && <Pulse>Waiting for our team to check your video</Pulse>}
                <p className="m-0 text-sm text-muted">Upload not working? <a className="underline" href={conditionVideoLink({ code: b.code, moment: 'Pickup', bike, registrationNo: h.registrationNo })} target="_blank" rel="noreferrer">Send it on WhatsApp</a> instead. We delete uploaded videos after {VIDEO_KEEP_DAYS} days.</p>
              </>
            )}
          </Step>

          <Step n={2} title="Check and sign your rental slip" done={false} locked={video.status !== 'CONFIRMED'}>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-x-6 gap-y-2 rounded-[22px] bg-field p-5 text-[15px]">
              <KV k="Bike" v={`${bike} · ${h.registrationNo ?? ''}${h.colour ? ` · ${h.colour}` : ''}`} />
              <KV k="Starting km" v={`${p.odometerKm.toLocaleString('en-IN')} km`} />
              <KV k="Pickup" v={formatDateTime(b.startAt)} />
              <KV k="Return by" v={formatDateTime(b.endAt)} />
              <KV k="Rent" v={formatPaise(b.totalPaise - b.depositPaise, true)} />
              <KV k="Security deposit" v={`${formatPaise(b.depositPaise, true)} (refundable)`} />
              <KV k="Helmets issued" v={String(p.helmets ?? '—')} />
              <KV k="Papers given" v={p.papers.length ? p.papers.map((x) => PAPER_LABEL[x]).join(', ') : 'None'} />
              <div className="col-span-full"><KV k="Existing marks" v={p.damageNotes || 'None noted'} /></div>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <label className="label min-w-0 flex-1">Spotted a mark we missed?<Input value={mark} onChange={(e) => setMark(e.target.value)} placeholder="e.g. Dent on the rear mudguard" /></label>
              <Button variant="field" disabled={mark.trim().length < 3 || !!busy} onClick={report}>{busy === 'mark' ? 'Sending…' : 'Add to the slip'}</Button>
            </div>
            <RentalTerms compact version={h.termsVersion} />
            <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-[18px] bg-field px-4 py-3 text-base">
              <input type="checkbox" checked={agreed} onChange={() => setAgreed(!agreed)} className="h-[22px] w-[22px] flex-none accent-ink" />
              I agree to the rental slip and its terms.
            </label>
            <label className="label">Confirm it&apos;s you: your Valley Ride password
              <Input type="password" autoComplete="current-password" className="h-14 max-w-[420px]" value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            {error && <p role="alert" className="m-0 rounded-[20px] bg-orange-tint px-4 py-3 text-sm text-orange-ink">{error}</p>}
            <Button size="lg" className="self-start" disabled={!agreed || !password || !!busy} onClick={sign}>{busy === 'sign' ? 'Signing…' : 'Sign and start the ride'}</Button>
            <span className="text-sm text-muted">Your slip gets a &ldquo;Digitally signed by&rdquo; seal with your name, the time and how you confirmed it.</span>
          </Step>
        </>
      )}
    </div>
  );
}

function Step({ n, title, done, locked, children }: { n: number; title: string; done: boolean; locked?: boolean; children: React.ReactNode }) {
  return (
    <section className={cn('flex flex-col gap-4 rounded-sheet bg-surface p-7', locked && 'opacity-60')}>
      <div className="flex items-center gap-3">
        <span className={cn('flex h-9 w-9 items-center justify-center rounded-full text-[15px]', done ? 'bg-ink text-surface' : 'border-2 border-ink')}>{done ? <Icon name="check" size={18} strokeWidth={2} /> : n}</span>
        <h2 className="m-0 text-2xl font-normal">{title}</h2>
      </div>
      {locked ? <p className="m-0 text-muted">Opens once our team has checked your video.</p> : children}
    </section>
  );
}
const Pulse = ({ children }: { children: React.ReactNode }) => (
  <div role="status" className="flex items-center gap-2.5 rounded-[20px] bg-orange-tint px-4 py-3.5 text-[15px] text-orange-ink"><span className="h-2 w-2 animate-pulse rounded-full bg-orange" />{children}</div>
);
const KV = ({ k, v }: { k: string; v: string }) => <div className="flex flex-col"><span className="text-[13px] text-muted">{k}</span><span>{v}</span></div>;
