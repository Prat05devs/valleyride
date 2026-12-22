'use client';

import { PAPER_LABEL, SLIP_RULES, VEHICLE_PAPERS, type CheckinDTO, type VehiclePaper } from '@valleyride/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { use, useState } from 'react';
import { ConditionVideoPanel } from '@/components/admin/condition-video-panel';
import { PhotoSlots, type Shot } from '@/components/admin/photo-slots';
import { Panel } from '@/components/admin/ui';
import { CheckinForm } from '@/components/checkin/checkin-form';
import { Icon } from '@/components/brand/icon';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { useAdminBooking } from '@/lib/admin';
import { api, API_URL, ApiError } from '@/lib/api-client';
import { shortName } from '@/lib/bikes';
import { formatDateTime, formatTime } from '@/lib/format';
import type { HandoverView } from '@/lib/pickup';
import { cn } from '@/lib/utils';

const CHECKS = ['Driving licence matches the uploaded copy and is valid for this bike', 'ID proof matches the customer', 'Customer is the person who booked'];
const CLOSE_UPS = ['Mark 1', 'Mark 2', 'Mark 3', 'Mark 4'];
const FUEL = [['100', 'Full'], ['75', 'About 3/4'], ['50', 'Half'], ['25', 'About 1/4']];

/**
 * Pickup at the desk (design §3): check-in → originals → readings, helmets and papers → the rider's condition video,
 * confirmed here → the rider signs on their phone (or on this device with their password) → ONGOING.
 */
export default function HandoverPage({ params }: { params: Promise<{ bookingId: string }> }) {
  const { bookingId } = use(params);
  const qc = useQueryClient();
  const { data: b, refetch } = useAdminBooking(bookingId, (x) => (x?.status === 'CONFIRMED' ? 4000 : false));
  const hv = useQuery({ queryKey: ['handover', bookingId], queryFn: () => api.get<HandoverView>(`/bookings/${bookingId}/handover`), refetchInterval: 4000 });
  const checkin = useQuery({ queryKey: ['checkin', bookingId], queryFn: () => api.get<CheckinDTO>(`/bookings/${bookingId}/checkin`) });
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [shots, setShots] = useState<Shot[]>([]);
  const [notes, setNotes] = useState('');
  const [odo, setOdo] = useState<string>('');
  const [fuel, setFuel] = useState('75');
  const [helmets, setHelmets] = useState(String(SLIP_RULES.helmetsIncluded));
  const [papers, setPapers] = useState<VehiclePaper[]>(['RC', 'INSURANCE', 'PUC']);
  const [editCheckin, setEditCheckin] = useState(false);
  const [deskPassword, setDeskPassword] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!b || !hv.data || !checkin.data) return <Panel>Loading…</Panel>;
  const h = hv.data;
  const pickup = h.pickup;
  const signed = !!pickup?.signedAt;
  const checkedIn = !!checkin.data.details;
  const odometer = odo === '' ? b.vehicle.odometerKm : Number(odo);
  const docsApproved = ['DL', 'ID'].every((t) => b.documents.some((d) => (t === 'DL' ? d.type === 'DL' : d.type !== 'DL') && d.status === 'VERIFIED'));
  const ready = CHECKS.every((c) => checks[c]) && Number.isFinite(odometer) && checkedIn && docsApproved;
  const refresh = () => { void hv.refetch(); void refetch(); qc.invalidateQueries({ queryKey: ['admin', 'dashboard'] }); };

  async function record() {
    setBusy('record'); setError(null);
    try {
      await api.post(`/admin/bookings/${bookingId}/handover`, {
        odometerKm: odometer, fuelLevel: Number(fuel), helmetsIssued: Number(helmets), papers,
        photos: shots.map(({ key, label }) => ({ key, label })), damageNotes: notes.trim() || undefined, licenceChecked: true,
      });
      refresh();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not save'); } finally { setBusy(null); }
  }
  async function deskSign() {
    setBusy('sign'); setError(null);
    try { await api.post(`/admin/bookings/${bookingId}/sign`, { acceptedTerms: true, password: deskPassword }); setDeskPassword(''); refresh(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not sign'); } finally { setBusy(null); }
  }

  if (b.status !== 'CONFIRMED' && !signed) return <Panel title={`${b.code} is ${b.status.toLowerCase().replace('_', ' ')}`}><Link href={`/admin/bookings/${b.id}`} className="underline">Open the booking</Link></Panel>;

  const steps = [checkedIn, !!pickup, h.video.pickup.status === 'CONFIRMED', signed];
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><span className="text-sm text-muted">Pickup · {b.code} · {formatDateTime(b.startAt)}</span><h1 className="mt-0.5 text-[34px] font-normal tracking-[-0.4px]">{b.customer.name ?? b.customer.phone} · {shortName(b.model.name)} · {b.vehicle.registrationNo}</h1></div>
        <div className="flex min-w-[220px] flex-col gap-1.5"><span className="text-right text-sm text-muted">{signed ? 'Done' : `${steps.filter(Boolean).length} of 4 steps done`}</span><div className="h-2 overflow-hidden rounded-full bg-surface"><div className="h-full rounded bg-ink" style={{ width: `${steps.filter(Boolean).length * 25}%` }} /></div></div>
      </div>
      {!docsApproved && !pickup && (
        <section role="alert" className="flex flex-wrap items-center gap-3 rounded-sheet bg-orange-tint p-[22px] text-orange-ink">
          <span className="min-w-0 flex-[1_1_320px]"><b className="font-medium">The driving licence and ID aren&apos;t approved yet.</b> Check the originals and approve both before handing over the bike. If they can&apos;t be approved, cancel the booking with a full refund.</span>
          <Link href="/admin/customers" className="inline-flex h-11 items-center rounded-full bg-ink px-[18px] text-[15px] text-surface">Approve documents</Link>
          <Link href={`/admin/bookings/${b.id}`} className="inline-flex h-11 items-center rounded-full bg-surface px-[18px] text-[15px] text-ink">Cancel with full refund</Link>
        </section>
      )}

      {signed ? (
        <Panel title="Ride started">
          <div role="status" className="flex items-center gap-2.5 rounded-[20px] bg-field px-4 py-3.5 text-[15px]"><Icon name="check" />Rental slip signed by {b.customer.name ?? 'the rider'} at {formatTime(pickup!.signedAt!)}{pickup!.signedOn === 'STAFF_DEVICE' ? ' on the desk device' : ''}</div>
          <div className="flex flex-wrap gap-2">
            <a href={`${API_URL}/api/v1/bookings/${b.id}/slip.pdf`} className="inline-flex h-12 items-center gap-2 rounded-full bg-field px-6"><Icon name="doc" size={18} />Rental slip</a>
            <Link href="/admin" className="inline-flex h-12 items-center rounded-full bg-ink px-6 text-surface">Back to today</Link>
          </div>
        </Panel>
      ) : (
        <>
          <Panel title="1 · Check-in" action={checkedIn && <button type="button" className="text-sm underline" onClick={() => setEditCheckin(!editCheckin)}>{editCheckin ? 'Close' : 'Correct details'}</button>}>
            {checkedIn && !editCheckin ? (
              <div className="flex items-center gap-2.5 rounded-[20px] bg-field px-4 py-3.5 text-[15px]"><Icon name="check" />
                {checkin.data.details!.completedVia === 'STAFF' ? 'Filled in at the desk' : 'Done by the rider'} · staying at {checkin.data.details!.stay.type === 'DORM_HUB' ? `Dorm Hub, room ${checkin.data.details!.stay.roomNo}` : checkin.data.details!.stay.name} · going to {checkin.data.details!.destination}</div>
            ) : (
              <>
                {!checkedIn && <p className="m-0 text-[15px] text-orange-ink">The rider hasn&apos;t checked in. Ask them to do it on their phone (My bookings → Check in now), or fill it in together here.</p>}
                <CheckinForm bookingId={bookingId} mobile={b.customer.phone} staff onSaved={() => { setEditCheckin(false); void checkin.refetch(); }} />
              </>
            )}
            {checkin.data.missing.some((m) => m !== 'DETAILS') && <p className="m-0 text-sm text-orange-ink">No {checkin.data.missing.filter((m) => m !== 'DETAILS').map((m) => (m === 'DL' ? 'driving licence' : 'ID proof')).join(' or ')} uploaded: check the originals carefully.</p>}
          </Panel>

          {!pickup ? (
            <>
              <Panel title="2 · Check the originals">
                {CHECKS.map((c) => (
                  <label key={c} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-[18px] bg-field px-3.5 text-base">
                    <input type="checkbox" checked={!!checks[c]} onChange={() => setChecks({ ...checks, [c]: !checks[c] })} className="h-[22px] w-[22px] accent-ink" />{c}
                  </label>
                ))}
              </Panel>
              <div className="flex flex-wrap items-stretch gap-4">
                <Panel title="Readings and handover" className="flex-[1_1_320px]">
                  <label className="label">Odometer (km)<Input inputMode="numeric" value={odo === '' ? String(b.vehicle.odometerKm) : odo} onChange={(e) => setOdo(e.target.value.replace(/\D/g, ''))} /></label>
                  <label className="label">Fuel<Select value={fuel} onChange={(e) => setFuel(e.target.value)}>{FUEL.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></label>
                  <label className="label">Helmets handed over<Select value={helmets} onChange={(e) => setHelmets(e.target.value)}><option>0</option><option>1</option><option>2</option></Select></label>
                  <span className="text-[15px]">Papers given with the bike</span>
                  <div className="flex flex-wrap gap-2">{VEHICLE_PAPERS.map((p) => (
                    <button key={p} type="button" aria-pressed={papers.includes(p)} onClick={() => setPapers(papers.includes(p) ? papers.filter((x) => x !== p) : [...papers, p])}
                      className={cn('h-10 rounded-full px-4 text-sm', papers.includes(p) ? 'bg-ink text-surface' : 'bg-field')}>{PAPER_LABEL[p]}</button>
                  ))}</div>
                </Panel>
                <Panel title="Existing marks" className="flex-[1_1_320px]" action={<span className="text-sm text-muted">Close-ups optional</span>}>
                  <label className="label">Marks already on the bike<Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Small scratch on the left side panel" /></label>
                  <PhotoSlots bookingId={bookingId} labels={CLOSE_UPS} value={shots} onChange={setShots} />
                </Panel>
              </div>
              {error && <p role="alert" className="m-0 rounded-[20px] bg-orange-tint px-4 py-3 text-sm text-orange-ink">{error}</p>}
              <div className="flex flex-wrap justify-end gap-2.5">
                <Link href={`/admin/bookings/${b.id}`} className="inline-flex h-14 items-center rounded-full bg-surface px-[22px]">Back to booking</Link>
                <Button size="lg" className="h-14" disabled={!ready || !!busy} onClick={record}>{busy === 'record' ? 'Saving…' : 'Save and allot the bike'}</Button>
              </div>
            </>
          ) : (
            <>
              <Panel title="2 · Bike allotted">
                <p className="m-0 text-[15px] text-muted">{pickup.odometerKm.toLocaleString('en-IN')} km · {pickup.helmets ?? 0} helmet(s) · papers: {pickup.papers.length ? pickup.papers.map((p) => PAPER_LABEL[p]).join(', ') : 'none'}{pickup.damageNotes ? ` · marks: ${pickup.damageNotes.replace(/\n/g, '; ')}` : ''}</p>
              </Panel>
              <ConditionVideoPanel step="3 · " bookingId={bookingId} type="PICKUP" returnBy={b.endAt} video={h.video.pickup} code={b.code} riderWhatsapp={checkin.data.details?.whatsappPhone ?? b.customer.phone} onChange={refresh} />
              <Panel title="4 · Rider signs">
                {h.video.pickup.status !== 'CONFIRMED' ? <p className="m-0 text-[15px] text-muted">The rider can sign once the video is checked.</p> : (
                  <>
                    <div className="flex items-center gap-2.5 rounded-[20px] bg-orange-tint px-4 py-3.5 text-[15px] text-orange-ink"><span className="h-2 w-2 animate-pulse rounded-full bg-orange" />Waiting for the rider to sign on their phone (My bookings → this booking → Check and sign)</div>
                    <details className="text-[15px]"><summary className="cursor-pointer">No phone? The rider signs here with their own password</summary>
                      <div className="mt-3 flex flex-wrap items-end gap-2">
                        <label className="label">Rider&apos;s Valley Ride password (typed by the rider)<Input type="password" autoComplete="off" value={deskPassword} onChange={(e) => setDeskPassword(e.target.value)} /></label>
                        <Button disabled={!deskPassword || !!busy} onClick={deskSign}>{busy === 'sign' ? 'Signing…' : 'Rider agrees and signs'}</Button>
                      </div>
                    </details>
                  </>
                )}
                {error && <p role="alert" className="m-0 text-sm text-orange-ink">{error}</p>}
              </Panel>
            </>
          )}
        </>
      )}
    </>
  );
}
