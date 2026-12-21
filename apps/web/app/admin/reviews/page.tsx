'use client';

import type { AdminReviewDTO } from '@valleyride/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { PageTitle } from '@/components/admin/ui';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api-client';
import { shortName } from '@/lib/bikes';
import { formatDate } from '@/lib/format';
import { useMe } from '@/lib/use-me';
import { cn } from '@/lib/utils';

type Data = { reviews: AdminReviewDTO[]; summary: { count: number; average: number | null; byStars: Record<number, number> } };
const stars = (n: number) => <span className="tracking-[2px] text-orange" aria-label={`${n} out of 5 stars`}>{'★'.repeat(n)}<span className="text-line">{'★'.repeat(5 - n)}</span></span>;

/**
 * Riders' ratings after each return. Reviews the rider allowed to be public can be shown on the website (an admin
 * picks them); low ratings get a WhatsApp follow-up button so a bad day can still be put right.
 */
export default function ReviewsPage() {
  const { data: me } = useMe();
  const [filter, setFilter] = useState<number | null>(null);
  const { data, refetch, isError } = useQuery({
    queryKey: ['admin', 'reviews', filter], refetchInterval: 30_000,
    queryFn: () => api.get<Data>(`/admin/reviews${filter ? `?rating=${filter}` : ''}`),
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const s = data?.summary;

  async function feature(r: AdminReviewDTO) {
    setBusy(r.id); setError(null);
    try { await api.patch(`/admin/reviews/${r.id}`, { featured: !r.featured }); await refetch(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not update the review'); } finally { setBusy(null); }
  }

  return (
    <>
      <PageTitle title="Reviews" sub={s ? (s.count ? `${s.average} average from ${s.count} rating${s.count === 1 ? '' : 's'} · ${data!.reviews.filter((r) => r.featured).length} on the website` : 'No ratings yet') : 'Loading…'} />
      {isError && <p role="alert">Could not load reviews. <button type="button" className="underline" onClick={() => void refetch()}>Try again</button></p>}
      {s && s.count > 0 && (
        <section aria-label="Ratings by stars" className="flex flex-col gap-2 rounded-sheet bg-surface p-[22px]">
          {[5, 4, 3, 2, 1].map((n) => (
            <button key={n} type="button" aria-pressed={filter === n} onClick={() => setFilter(filter === n ? null : n)} className={cn('flex items-center gap-3 rounded-full px-3 py-1.5 text-left text-sm', filter === n && 'bg-field')}>
              <span className="w-20">{n} star{n > 1 ? 's' : ''}</span>
              <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-field"><span className="block h-full rounded-full bg-orange" style={{ width: `${((s.byStars[n] ?? 0) / s.count) * 100}%` }} /></span>
              <span className="w-10 text-right text-muted">{s.byStars[n] ?? 0}</span>
            </button>
          ))}
          {filter && <button type="button" className="self-start text-sm underline" onClick={() => setFilter(null)}>Show all</button>}
        </section>
      )}
      {error && <p role="alert" className="m-0 rounded-[20px] bg-orange-tint px-4 py-3 text-sm text-orange-ink">{error}</p>}
      <div className="flex flex-col gap-3">
        {data?.reviews.length === 0 && <p className="rounded-sheet bg-surface p-6 text-muted">{filter ? 'No ratings with these stars.' : 'Ratings appear here after riders return their bikes.'}</p>}
        {data?.reviews.map((r) => (
          <article key={r.id} className="flex flex-wrap items-start gap-4 rounded-sheet bg-surface p-[22px]">
            <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-3 text-lg">{stars(r.rating)}<span>{r.rider.name ?? 'No name given'}</span></div>
              <span className="text-sm text-muted">
                <Link href={`/admin/bookings/${r.booking.id}`} className="underline">{r.booking.code}</Link>
                {r.booking.model ? ` · ${shortName(r.booking.model)}` : ''} · rated {formatDate(r.createdAt)}
              </span>
              {r.comment ? <p className="m-0 mt-1 text-[16px] leading-[1.5]">&ldquo;{r.comment}&rdquo;</p> : <p className="m-0 mt-1 text-sm text-muted">Stars only, no note.</p>}
              {r.tags.length > 0 && <div className="mt-1 flex flex-wrap gap-1.5">{r.tags.map((t) => <span key={t} className="rounded-full bg-field px-3 py-1 text-[13px]">{t}</span>)}</div>}
            </div>
            <div className="flex flex-[0_1_260px] flex-col items-start gap-2">
              {r.featured ? <span className="rounded-full bg-ink px-3 py-1 text-[13px] text-surface">On the website</span>
                : <span className="text-[13px] text-muted">{r.publicOk ? 'Rider allows it on the website' : 'Private: the rider did not allow the website'}</span>}
              {me?.role === 'admin' && r.publicOk && (
                <Button size="sm" variant={r.featured ? 'field' : 'default'} disabled={busy === r.id} onClick={() => feature(r)}>{r.featured ? 'Remove from website' : 'Show on website'}</Button>
              )}
              {r.rating <= 3 && r.rider.phone && (
                <a className="inline-flex h-11 items-center rounded-full bg-orange-tint px-[18px] text-[15px] text-orange-ink" target="_blank" rel="noreferrer"
                  href={`https://wa.me/${r.rider.phone.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi ${r.rider.name?.split(' ')[0] ?? ''}, this is Valley Ride. Thank you for your rating of ride ${r.booking.code}. We're sorry it wasn't better. Could you tell us what went wrong?`)}`}>
                  Follow up on WhatsApp</a>
              )}
            </div>
          </article>
        ))}
      </div>
    </>
  );
}
