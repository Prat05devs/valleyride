'use client';

import { PAPER_LABEL, STAY_LABEL, type CheckinDTO } from '@valleyride/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { use, useState } from 'react';
import { ConditionVideoFile } from '@/components/admin/condition-video-file';
import { DeskPay } from '@/components/admin/desk-pay';
import { KV, Panel } from '@/components/admin/ui';
import { Icon } from '@/components/brand/icon';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { docLabel, useAdminBooking } from '@/lib/admin';
import { api, API_URL, ApiError } from '@/lib/api-client';
import { newIdempotencyKey } from '@/lib/hold';
import type { HandoverView } from '@/lib/pickup';
import { shortName } from '@/lib/bikes';
import { formatDateTime, formatMinus, formatPaise } from '@/lib/format';

const KIND: Record<string, string> = { RENTAL: 'Rental + deposit', EXTRA: 'Extension', REFUND: 'Refund', DEPOSIT: 'Deposit' };
const short = (s: string | null) => (s && s.length > 14 ? `${s.slice(0, 9)}…${s.slice(-3)}` : s ?? '—');

export default function AdminBookingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const qc = useQueryClient();
  const { data: b, refetch } = useAdminBooking(id);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [fullRefund, setFullRefund] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(newIdempotencyKey);
  const checkin = useQuery({ queryKey: ['checkin', id], queryFn: () => api.get<CheckinDTO>(`/bookings/${id}/checkin`), enabled: !!b && b.status !== 'PENDING_PAYMENT' && b.status !== 'EXPIRED' });
  const handover = useQuery({ queryKey: ['handover', id], queryFn: () => api.get<HandoverView>(`/bookings/${id}/handover`), enabled: !!b?.handovers.length });
  const videos = handover.data?.video;
  if (!b) return <Panel>Loading…</Panel>;
  const dl = b.documents.find((d) => d.type === 'DL');
  const idDoc = b.documents.find((d) => d.type !== 'DL');
  const pickup = b.handovers.find((h) => h.type === 'PICKUP');
  const ret = b.handovers.find((h) => h.type === 'RETURN');
  const ci = checkin.data?.details;
  const hasSlip = !['PENDING_PAYMENT', 'EXPIRED'].includes(b.status) && b.payments.some((p) => p.kind === 'RENTAL' && p.status !== 'FAILED' && p.status !== 'CREATED');
  const docText = (d?: { status: string }) => (!d ? 'Not uploaded' : d.status === 'VERIFIED' ? 'Verified' : d.status === 'PENDING' ? 'Waiting for review' : 'New photo requested');

  async function cancel() {
    setError(null);
    try { await api.post(`/admin/bookings/${id}/cancel`, { reason: reason.trim() || (fullRefund ? 'Documents not approved' : undefined), fullRefund }, { idempotencyKey: key }); setCancelling(false); await refetch(); qc.invalidateQueries({ queryKey: ['admin', 'dashboard'] }); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not cancel'); }
  }

  async function refundGiven(paymentId: string, method: 'CASH' | 'UPI') {
    setError(null);
    try { await api.post(`/admin/bookings/${id}/desk-refund/${paymentId}`, { method }); await refetch(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not save'); }
  }

  return (
    <>
      {b.status === 'PENDING_PAYMENT' && b.holdExpiresAt && new Date(b.holdExpiresAt) > new Date() && <DeskPay booking={b} onPaid={() => void refetch()} />}
      <Link href="/admin/bookings" className="inline-flex h-10 items-center gap-2 self-start text-[15px]"><Icon name="back" size={18} />Calendar</Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3"><h1 className="m-0 text-[36px] font-medium tracking-[1px]">{b.code}</h1><Badge variant={b.status === 'CANCELLED' || b.status === 'EXPIRED' ? 'default' : b.status === 'PENDING_PAYMENT' ? 'orange' : 'ink'} className="h-8 text-sm">{b.status}</Badge></div>
        <div className="flex flex-wrap gap-2">
          {b.status === 'CONFIRMED' && <Link href={`/admin/handover/${b.id}`} className="inline-flex h-[50px] items-center rounded-full bg-ink px-[22px] text-[15px] text-surface">{pickup ? 'Continue pickup handover' : 'Start pickup handover'}</Link>}
          {b.status === 'ONGOING' && <Link href={`/admin/returns/${b.id}`} className="inline-flex h-[50px] items-center rounded-full bg-ink px-[22px] text-[15px] text-surface">Start return</Link>}
          {hasSlip && <a href={`${API_URL}/api/v1/bookings/${b.id}/slip.pdf`} target="_blank" rel="noreferrer" className="inline-flex h-[50px] items-center gap-2 rounded-full bg-surface px-[22px] text-[15px]"><Icon name="doc" size={18} />Print slip</a>}
          {(b.status === 'CONFIRMED' || b.status === 'PENDING_PAYMENT') && <Button variant="secondary" onClick={() => setCancelling(true)}>Cancel booking</Button>}
        </div>
      </div>
      {cancelling && (
        <Panel title="Cancel this booking?">
          <p className="m-0 text-[15px] text-muted">The cancellation policy applies: full rental refund more than 24 hours before pickup, 50% within 24 hours; the deposit is always refunded. The refund goes to the rider&apos;s card or UPI; money taken at the desk is handed back at the desk.</p>
          <label className="flex min-h-12 items-center gap-3 rounded-[18px] bg-field px-4 text-[15px]"><input type="checkbox" checked={fullRefund} onChange={() => setFullRefund(!fullRefund)} className="h-5 w-5 flex-none accent-ink" />We are cancelling (e.g. documents not approved): refund everything</label>
          <label className="label">Reason (kept in the audit log)<input className="field" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          {error && <p role="alert" className="m-0 text-sm text-orange-ink">{error}</p>}
          <div className="flex gap-2"><Button onClick={cancel}>Cancel and refund</Button><Button variant="ghost" onClick={() => setCancelling(false)}>Keep booking</Button></div>
        </Panel>
      )}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-4">
        <Panel title="Customer">
          <KV k="Name" v={b.customer.name ?? '—'} /><KV k="Phone" v={<a href={`tel:${b.customer.phone}`} className="underline">{b.customer.phone}</a>} />
          <KV k="Driving licence" v={docText(dl)} tone={dl?.status === 'VERIFIED' ? undefined : 'orange'} />
          <KV k={idDoc ? `ID proof · ${docLabel[idDoc.type]}` : 'ID proof'} v={docText(idDoc)} tone={idDoc?.status === 'VERIFIED' ? undefined : 'orange'} />
          <KV k="Check-in" v={ci ? (ci.completedVia === 'STAFF' ? 'Filled in at the desk' : 'Done by the rider') : 'Not yet'} tone={ci ? undefined : 'orange'} />
          {ci && <KV k="Emergency contact" v={`${ci.emergencyContact.name} · ${ci.emergencyContact.phone} (${ci.emergencyContact.relationship})`} />}
          <Link href="/admin/customers" className="text-sm text-muted underline">Review documents</Link>
        </Panel>
        <Panel title="Booking">
          <KV k="Bike" v={<Link href={`/admin/fleet/${b.vehicle.id}`} className="underline">{b.vehicle.registrationNo} · {shortName(b.model.name)}</Link>} />
          <KV k="Pickup" v={`${formatDateTime(b.startAt)} · ${b.pickupLocation ?? ''}`} />
          <KV k="Return" v={`${formatDateTime(b.endAt)} · ${b.returnLocation ?? ''}`} />
          <KV k="Billable" v={`${b.billableDays} ${b.billableDays === 1 ? 'day' : 'days'} · ${b.kmIncluded} km`} />
          <KV k="Coupon" v={b.couponCode ?? 'None'} />
          {ci && <KV k="Staying at" v={`${STAY_LABEL[ci.stay.type]}${ci.stay.type === 'DORM_HUB' ? `, room ${ci.stay.roomNo}` : ` · ${ci.stay.name}`}`} />}
          {ci && <KV k="Going to" v={ci.destination} />}
          {pickup && <KV k="Odometer at pickup" v={`${pickup.odometerKm.toLocaleString('en-IN')} km · ${pickup.helmets ?? 0} helmet(s)`} />}
          {pickup && <KV k="Papers given" v={pickup.papers.length ? pickup.papers.map((x) => PAPER_LABEL[x]).join(', ') : 'None'} />}
          {pickup?.signedAt && <KV k="Slip signed" v={`${formatDateTime(pickup.signedAt)} · ${pickup.signedMethod === 'APP_DRAWN' ? 'drawn in the app' : pickup.signedOn === 'STAFF_DEVICE' ? 'password, desk device' : 'password, own phone'}`} />}
          {ret && <KV k="Odometer at return" v={`${ret.odometerKm.toLocaleString('en-IN')} km`} />}
        </Panel>
        <Panel title="Money">
          <KV k="Rental" v={formatPaise(b.rentalPaise, true)} />
          {b.discountPaise > 0 && <KV k="Discount" v={formatMinus(b.discountPaise)} />}
          {b.feesPaise > 0 && <KV k="One-way fee" v={formatPaise(b.feesPaise, true)} />}
          <KV k="GST" v={formatPaise(b.taxPaise, true)} />
          <KV k="Deposit" v={formatPaise(b.depositPaise, true)} />
          <div className="flex justify-between text-[15px] font-medium"><span>Total</span><span>{formatPaise(b.totalPaise, true)}</span></div>
          {ret?.charges && <><KV k="Deducted at return" v={formatMinus(ret.charges.deductionPaise)} /><KV k="Deposit given back" v={formatPaise(ret.charges.refundPaise, true)} /></>}
        </Panel>
      </div>
      {videos && (videos.pickup.file || videos.return.file) && (
        <Panel title="Condition videos">
          <ConditionVideoFile bookingId={id} type="PICKUP" video={videos.pickup} returnBy={b.status === 'CONFIRMED' || b.status === 'ONGOING' ? b.endAt : undefined} />
          <ConditionVideoFile bookingId={id} type="RETURN" video={videos.return} />
        </Panel>
      )}
      {b.payments.filter((p) => p.kind === 'REFUND' && p.desk && p.status !== 'REFUNDED').map((p) => (
        <Panel key={p.id} title={`Hand back ${formatPaise(p.amountPaise, true)} at the desk`}>
          <p className="m-0 text-[15px] text-muted">The rider paid at the desk and this booking was cancelled. Mark it once they have collected the money.</p>
          <div className="flex flex-wrap gap-2">{(['CASH', 'UPI'] as const).map((m) => <Button key={m} variant={m === 'CASH' ? 'default' : 'field'} onClick={() => void refundGiven(p.id, m)}>{m === 'CASH' ? 'Given in cash' : 'Given by UPI'}</Button>)}</div>
          {error && <p role="alert" className="m-0 text-sm text-orange-ink">{error}</p>}
        </Panel>
      ))}
      <Panel title="Payments" className="overflow-x-auto">
        <table className="w-full min-w-[680px] border-collapse text-sm">
          <thead><tr className="text-left text-[13px] text-muted"><th className="p-2.5 font-normal">Kind</th><th className="p-2.5 font-normal">Razorpay order</th><th className="p-2.5 font-normal">Payment / refund</th><th className="p-2.5 text-right font-normal">Amount</th><th className="p-2.5 font-normal">Status</th><th className="p-2.5 font-normal">When</th></tr></thead>
          <tbody>
            {b.payments.map((p) => (
              <tr key={p.id} className="border-t border-line">
                <td className="px-2.5 py-3">{KIND[p.kind] ?? p.kind}</td>{p.desk ? <td colSpan={2} className="px-2.5 py-3 text-muted">At the desk · {p.desk === 'UPI' ? 'UPI' : 'cash'}</td>
                  : <><td className="px-2.5 py-3 text-muted">{short(p.providerOrderId)}</td><td className="px-2.5 py-3 text-muted">{short(p.providerPaymentId)}</td></>}
                <td className="px-2.5 py-3 text-right font-medium">{p.kind === 'REFUND' ? '−' : ''}{formatPaise(p.amountPaise, true)}</td>
                <td className="px-2.5 py-3"><span className={`inline-flex h-[26px] items-center rounded-full px-2.5 text-xs ${p.status === 'CAPTURED' || p.status === 'REFUNDED' ? 'bg-ink text-surface' : p.status === 'FAILED' && p.kind !== 'REFUND' ? 'bg-field text-muted' : 'bg-orange-tint text-orange-ink'}`}>{p.kind === 'REFUND' && p.status === 'FAILED' ? 'FAILED · retry in Razorpay' : p.status}</span></td>
                <td className="px-2.5 py-3 text-muted">{formatDateTime(p.at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
      <Panel title="Activity">
        {b.activity.map((a, i) => (
          <div key={i} className="flex flex-wrap justify-between gap-2 border-t border-line py-2.5 text-sm"><span>{a.text}</span><span className="text-muted">{a.by} · {formatDateTime(a.at)}</span></div>
        ))}
      </Panel>
    </>
  );
}
