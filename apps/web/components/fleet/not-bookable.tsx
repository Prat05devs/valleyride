import Link from 'next/link';
import type { VehicleModelDTO } from '@valleyride/shared';
import { brandOf, shortName } from '@/lib/bikes';
import { formatPaise } from '@/lib/format';
import { SUPPORT_PHONE } from '@/lib/legal';

/**
 * In place of the booking panel when no bike of this model can be booked (owner, 22 December 2026): all of them are
 * in maintenance, or the model is retired. The page stays, so links and searches don't dead-end or bounce to the top.
 */
export function NotBookable({ model: m }: { model: VehicleModelDTO }) {
  const maint = m.availability === 'MAINTENANCE';
  const wa = `https://wa.me/${SUPPORT_PHONE.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi Valley Ride, when will the ${shortName(m.name)} be back?`)}`;
  return (
    <aside aria-label={`${shortName(m.name)} availability`} className="flex min-w-0 flex-col gap-[18px] rounded-[40px] bg-surface p-7">
      <div><div className="text-[15px] text-muted">{brandOf(m.name)}</div><h1 className="mt-1 text-[40px] font-normal tracking-[-0.6px]">{shortName(m.name)}<span className="block text-lg tracking-normal text-muted">on rent in Dehradun</span></h1></div>
      {maint && <div className="flex items-baseline gap-1.5"><span className="text-4xl font-medium">{formatPaise(m.pricePerDayPaise)}</span><span className="text-base text-muted">/day incl. 18% GST</span></div>}
      <div role="status" className="flex items-start gap-2.5 rounded-[20px] bg-orange-tint px-4 py-3.5 text-[15px] text-orange-ink">
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-orange" />
        <span>{maint
          ? <><b className="font-medium">In maintenance right now.</b> Every {shortName(m.name)} is being serviced, so it can&apos;t be booked at the moment. Check back soon, or pick another bike.</>
          : <><b className="font-medium">Retired.</b> The {shortName(m.name)} is no longer in our fleet. Pick another bike below.</>}</span>
      </div>
      <Link href="/fleet" className="flex h-[58px] items-center justify-center rounded-full bg-ink text-lg text-surface">See bikes you can book</Link>
      {maint && <a href={wa} target="_blank" rel="noreferrer" className="text-center text-[15px] underline">Ask on WhatsApp when it&apos;s back</a>}
    </aside>
  );
}
