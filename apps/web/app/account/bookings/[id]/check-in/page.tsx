'use client';

import type { BookingDTO } from '@valleyride/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use } from 'react';
import { CheckinForm } from '@/components/checkin/checkin-form';
import { Icon } from '@/components/brand/icon';
import { api } from '@/lib/api-client';
import { useMe } from '@/lib/use-me';

/** Web check-in after payment: the rental slip's customer section (docs/RENTAL-SLIP-PICKUP-DESIGN.md §5). */
export default function CheckInPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { data: me } = useMe();
  const booking = useQuery({ queryKey: ['booking', id], queryFn: () => api.get<BookingDTO>(`/bookings/${id}`) });
  const b = booking.data;
  return (
    <div className="flex flex-col gap-5">
      <Link href={`/account/bookings/${id}`} className="inline-flex h-11 items-center gap-2 self-start text-[15px]"><Icon name="back" size={18} />Booking {b?.code ?? ''}</Link>
      <div><h1 className="m-0 text-[40px] font-normal tracking-[-0.5px]">Check in</h1>
        <p className="m-0 mt-1 text-lg text-muted">Everything your rental slip asks for, so pickup at the desk takes a few minutes.</p></div>
      {b && b.status !== 'CONFIRMED'
        ? <div className="rounded-sheet bg-surface p-7 text-lg">Check-in is open from payment until pickup.</div>
        : me && <CheckinForm bookingId={id} mobile={me.phone} onSaved={(d) => { if (!d.missing.length) router.push(`/account/bookings/${id}`); }} />}
    </div>
  );
}
