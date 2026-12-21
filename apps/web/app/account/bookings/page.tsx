'use client';

import type { BookingDTO } from '@valleyride/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { api } from '@/lib/api-client';
import { bikePhoto, shortName } from '@/lib/bikes';
import { formatDate, formatDateTime, formatPaise } from '@/lib/format';
import { pickupIn, STATUS_LABEL, useCatalog } from '@/lib/use-catalog';
import { cn } from '@/lib/utils';

const UPCOMING = ['PENDING_PAYMENT', 'CONFIRMED', 'ONGOING'];

/** The one next step for a trip, so the rider never hunts for it: pay, start pickup, return, or rate. */
function nextStep(b: BookingDTO) {
  if (b.status === 'PENDING_PAYMENT') return { href: `/checkout/${b.id}`, label: 'Finish paying' };
  if (b.status === 'CONFIRMED' && pickupIn(b.startAt) === 'Pickup today') return { href: `/account/bookings/${b.id}/pickup`, label: 'Start pickup' };
  if (b.status === 'ONGOING') return { href: `/account/bookings/${b.id}`, label: 'Return the bike' };
  return { href: `/account/bookings/${b.id}`, label: 'View booking' };
}

/** Current and upcoming trips first, with their next step; past rides below, where a ride not rated yet asks for stars. */
export default function BookingsPage() {
  const { data, isError, isLoading, refetch } = useQuery({ queryKey: ['bookings'], queryFn: () => api.get<BookingDTO[]>('/bookings') });
  const { model, location } = useCatalog();
  const upcoming = (data ?? []).filter((b) => UPCOMING.includes(b.status) && !(b.status === 'PENDING_PAYMENT' && b.holdExpiresAt && new Date(b.holdExpiresAt) < new Date())).sort((a, b) => a.startAt.localeCompare(b.startAt));
  const past = (data ?? []).filter((b) => !upcoming.includes(b));
  const held = (data ?? []).filter((b) => ['CONFIRMED', 'ONGOING', 'COMPLETED'].includes(b.status));
  const rated = useQuery({ queryKey: ['my-reviews'], queryFn: () => api.get<{ bookingId: string; rating: number }[]>('/me/reviews') });
  const ratingOf = (id: string) => rated.data?.find((r) => r.bookingId === id)?.rating;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="m-0 text-[40px] font-normal tracking-[-0.6px]">My bookings</h1>
        <Link href="/book" className="inline-flex h-11 items-center rounded-full bg-surface px-5 text-[15px]">Book another ride</Link>
      </div>

      {isLoading && <p role="status">Loading bookings…</p>}
      {isError && <p role="alert">Could not load your bookings. <button type="button" className="underline" onClick={() => void refetch()}>Try again</button></p>}
      {data && !isError && upcoming.length === 0 && (
        <div className="flex flex-col items-start gap-4 rounded-sheet bg-surface p-8">
          <span className="text-xl">No upcoming trips</span>
          <Link href="/book" className="inline-flex h-12 items-center rounded-full bg-ink px-6 text-surface">Find a ride</Link>
        </div>
      )}

      {upcoming.map((b) => {
        const m = model(b.vehicleModelId);
        const next = nextStep(b);
        return (
          <Link key={b.id} href={next.href} className="flex flex-wrap items-center gap-5 rounded-sheet bg-surface p-5">
            <span className="flex h-[150px] flex-[1_1_200px] items-center justify-center rounded-3xl bg-field">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {m && <img src={bikePhoto(m)} alt={m.name} className="h-[130px] w-[88%] object-contain" />}
            </span>
            <span className="flex min-w-0 flex-[2_1_260px] flex-col gap-1.5">
              <span className="flex items-center gap-2"><Badge variant={b.status === 'PENDING_PAYMENT' ? 'orange' : 'ink'} className="h-7 text-[13px]">{STATUS_LABEL[b.status]}</Badge><span className="text-sm text-orange-ink">{b.status === 'ONGOING' ? `Return ${formatDateTime(b.endAt)}` : pickupIn(b.startAt)}</span></span>
              <span className="text-2xl">{m ? shortName(m.name) : ''} · {b.code}</span>
              <span className="text-[15px] text-muted">{formatDateTime(b.startAt)} → {formatDateTime(b.endAt)} · {location(b.pickupLocationId)?.name}</span>
            </span>
            <span className="flex flex-[1_1_160px] flex-col items-end gap-1">
              <span className="text-[22px] font-medium">{formatPaise(b.totalPaise, true)}</span><span className="text-sm text-muted">incl. {formatPaise(b.depositPaise)} deposit</span>
              <span className="mt-2 inline-flex h-[46px] items-center rounded-full bg-ink px-[22px] text-[15px] text-surface">{next.label}</span>
            </span>
          </Link>
        );
      })}

      {past.length > 0 && <h2 className="m-0 mt-3 text-2xl font-normal">Past rides</h2>}
      {past.length > 0 && (
        <div className="rounded-sheet bg-surface px-6 py-2">
          {past.map((b, i) => {
            const m = model(b.vehicleModelId);
            return (
              <Link key={b.id} href={`/account/bookings/${b.id}${(b.status === 'COMPLETED' || b.status === 'DEPOSIT_SETTLED') && rated.data && !ratingOf(b.id) ? '#rate' : ''}`} className={cn('flex flex-wrap items-center gap-4 py-4', i < past.length - 1 && 'border-b border-line')}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {m && <img src={bikePhoto(m)} alt={m.name} className="h-16 w-20 object-contain" />}
                <span className="flex-[1_1_240px]"><span className="block text-lg">{m ? shortName(m.name) : ''} · {b.code}</span><span className="text-sm text-muted">{formatDate(b.startAt)} → {formatDate(b.endAt)} · {location(b.pickupLocationId)?.name}</span></span>
                <Badge className="h-8">{b.status === 'DEPOSIT_SETTLED' ? `Deposit refunded · ${formatPaise(b.depositPaise)}` : b.status === 'COMPLETED' ? 'Deposit being checked' : STATUS_LABEL[b.status]}</Badge>
                {(b.status === 'COMPLETED' || b.status === 'DEPOSIT_SETTLED') && rated.data && (ratingOf(b.id)
                  ? <span className="text-sm text-orange" aria-label={`You rated ${ratingOf(b.id)} out of 5`}>{'★'.repeat(ratingOf(b.id)!)}<span className="text-line">{'★'.repeat(5 - ratingOf(b.id)!)}</span></span>
                  : <span className="inline-flex h-8 items-center rounded-full bg-ink px-3.5 text-[13px] text-surface">Rate your ride</span>)}
              </Link>
            );
          })}
        </div>
      )}

      {held.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-sheet bg-dark px-7 py-6 text-surface">
          <span><span className="block text-sm text-white/80">Deposit held with us</span><span className="text-[30px] font-medium">{formatPaise(held.reduce((s, b) => s + b.depositPaise, 0))}</span></span>
          <span className="max-w-[420px] text-[15px] text-white/85">Refunded after you return {held.length === 1 ? `the ${shortName(model(held[0]!.vehicleModelId)?.name ?? 'bike')}` : 'each bike'} and it passes inspection.</span>
        </div>
      )}
    </>
  );
}
