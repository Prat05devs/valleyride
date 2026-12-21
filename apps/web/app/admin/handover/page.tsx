'use client';

import Link from 'next/link';
import { PageTitle, Panel } from '@/components/admin/ui';
import { DeskPay } from '@/components/admin/desk-pay';
import { useDashboard, useDeskHolds } from '@/lib/admin';
import { shortName } from '@/lib/bikes';
import { formatDateTime, formatTime } from '@/lib/format';

export default function PickupsToday() {
  const { data: d } = useDashboard();
  const { data: holds } = useDeskHolds();
  const list = (d?.pickups ?? []).filter((p) => p.status === 'CONFIRMED' || p.status === 'ONGOING');
  return (
    <>
      <PageTitle title="Pickups" sub="Today, all pickup points" />
      {!!holds?.length && (
        <section aria-label="Paying at the desk" className="flex flex-col gap-3">
          <div><h2 className="m-0 text-xl font-normal">Not paid yet</h2><p className="m-0 mt-1 text-sm text-muted">Bikes held on the website right now. If the rider is at the desk, match the code on their phone, take the money and record it here. The others are paying online.</p></div>
          {holds.map((h) => <DeskPay key={h.id} booking={h} who={<>{h.customer.name ?? h.customer.phone} · {shortName(h.model.name)} · {h.vehicle.registrationNo} · from {formatDateTime(h.startAt)}{h.customer.docs === 'missing' ? ' · documents missing' : ''}</>} />)}
        </section>
      )}
      <Panel className="py-2">
        {list.length === 0 && <p className="py-4 text-muted">No pickups today.</p>}
        {list.map((p) => (
          <div key={p.id} className="flex flex-wrap items-center gap-3.5 border-t border-line py-3.5 first:border-t-0">
            <span className="w-[72px] text-[17px] font-medium">{formatTime(p.startAt)}</span>
            <span className="min-w-0 flex-[1_1_220px]"><span className="block">{p.customer.name ?? p.customer.phone} · {shortName(p.model.name)} · {p.vehicle.registrationNo}</span><span className="text-sm text-muted">{p.code}</span></span>
            {p.status === 'ONGOING' ? <span className="text-sm text-muted">Picked up</span>
              : <Link href={`/admin/handover/${p.id}`} className="inline-flex h-[42px] items-center rounded-full bg-ink px-4 text-sm text-surface">Start handover</Link>}
          </div>
        ))}
      </Panel>
      <p className="text-sm text-muted">Booking for another day? Open it from the <Link href="/admin/bookings" className="underline">calendar</Link>.</p>
    </>
  );
}
