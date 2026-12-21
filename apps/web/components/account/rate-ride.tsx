'use client';

import { REVIEW_TAGS, type ReviewDTO } from '@valleyride/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import { api, ApiError } from '@/lib/api-client';
import { GOOGLE_REVIEW_URL } from '@/lib/legal';
import { cn } from '@/lib/utils';

const VERDICT = ['Tap a star', 'Sorry it went badly', 'Not great', 'It was okay', 'Good ride', 'Loved it'];

/**
 * After the return: stars are required, tags and a note are optional. With the rider's consent staff can show it on
 * the website; a happy rider is asked (never pushed) to post it on Google too, with their note already copied.
 */
export function RateRide({ bookingId, firstName }: { bookingId: string; firstName?: string | null }) {
  const qc = useQueryClient();
  const saved = useQuery({ queryKey: ['review', bookingId], queryFn: () => api.get<ReviewDTO | null>(`/bookings/${bookingId}/review`) });
  const [editing, setEditing] = useState(false);
  const [rating, setRating] = useState(0);
  const [tags, setTags] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const [publicOk, setPublicOk] = useState(false); // opt-in: a pre-ticked box is not consent
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const r = saved.data;
    if (r) { setRating(r.rating); setTags(r.tags); setComment(r.comment ?? ''); setPublicOk(r.publicOk); }
  }, [saved.data]);

  if (saved.isLoading) return null;
  const done = !!saved.data && !editing;

  async function submit() {
    setBusy(true); setError(null);
    try {
      const r = await api.put<ReviewDTO>(`/bookings/${bookingId}/review`, { rating, tags, comment: comment.trim() || undefined, publicOk });
      qc.setQueryData(['review', bookingId], r);
      qc.invalidateQueries({ queryKey: ['my-reviews'] });
      setEditing(false);
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not save your rating. Please try again.'); } finally { setBusy(false); }
  }
  async function toGoogle() {
    if (comment.trim()) { try { await navigator.clipboard.writeText(comment.trim()); setCopied(true); } catch { /* clipboard blocked: they can type it */ } }
    window.open(GOOGLE_REVIEW_URL!, '_blank', 'noopener');
  }

  const stars = (size: number, interactive: boolean) => (
    <div role={interactive ? 'radiogroup' : undefined} aria-label={interactive ? 'Your rating' : `${rating} out of 5 stars`} className="flex gap-1.5">
      {[1, 2, 3, 4, 5].map((n) => interactive ? (
        <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} star${n > 1 ? 's' : ''}`} onClick={() => setRating(n)}
          className={cn('flex items-center justify-center rounded-full transition-transform active:scale-90', n <= rating ? 'text-orange' : 'text-line')} style={{ width: size + 8, height: size + 8 }}>
          <Star size={size} />
        </button>
      ) : <span key={n} className={n <= rating ? 'text-orange' : 'text-line'}><Star size={size} /></span>)}
    </div>
  );

  if (done) return (
    <section id="rate" className="flex scroll-mt-28 flex-col gap-3 rounded-sheet bg-surface p-7">
      <h2 className="m-0 text-2xl font-normal">Thank you{firstName ? `, ${firstName}` : ''}!</h2>
      {stars(26, false)}
      {saved.data!.comment && <p className="m-0 text-[17px] leading-[1.5]">&ldquo;{saved.data!.comment}&rdquo;</p>}
      {GOOGLE_REVIEW_URL && saved.data!.rating >= 4 && (
        <div className="flex flex-col gap-2 rounded-[22px] bg-field p-4">
          <span className="text-[15px]">Would you share it on Google too? It helps other riders find us.{comment.trim() ? ' We copy your note so you can paste it.' : ''}</span>
          <Button variant="secondary" className="self-start" onClick={toGoogle}>{copied ? 'Note copied · opening Google' : 'Review us on Google'}</Button>
        </div>
      )}
      <button type="button" className="self-start text-sm underline" onClick={() => setEditing(true)}>Edit my rating</button>
    </section>
  );

  return (
    <section id="rate" className="flex scroll-mt-28 flex-col gap-4 rounded-sheet bg-surface p-7">
      <div><h2 className="m-0 text-2xl font-normal">How was your ride?</h2><p className="m-0 mt-1 text-[15px] text-muted">Your rating helps us keep every bike and every pickup as good as it should be.</p></div>
      <div className="flex flex-wrap items-center gap-4">{stars(34, true)}<span className="text-[17px]">{VERDICT[rating]}</span></div>
      {rating > 0 && (
        <>
          <div className="flex flex-wrap gap-2" aria-label="What stood out (optional)">
            {REVIEW_TAGS.map((t) => {
              const on = tags.includes(t);
              return <button key={t} type="button" aria-pressed={on} onClick={() => setTags(on ? tags.filter((x) => x !== t) : [...tags, t])}
                className={cn('h-10 rounded-full px-4 text-sm', on ? 'bg-ink text-surface' : 'bg-field')}>{t}</button>;
            })}
          </div>
          <label className="label"><span>A few words <span className="text-muted">(optional)</span></span>
            <Textarea value={comment} maxLength={1000} onChange={(e) => setComment(e.target.value)} placeholder={rating >= 4 ? 'What did you enjoy? Where did you ride?' : 'What should we do better?'} /></label>
          <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-[18px] bg-field px-4 py-3 text-[15px]">
            <input type="checkbox" checked={publicOk} onChange={() => setPublicOk(!publicOk)} className="h-[22px] w-[22px] flex-none accent-ink" />
            Valley Ride may show my first name, stars and note on its website.
          </label>
        </>
      )}
      {error && <p role="alert" className="m-0 rounded-[20px] bg-orange-tint px-4 py-3 text-sm text-orange-ink">{error}</p>}
      <div className="flex flex-wrap gap-2.5">
        <Button size="lg" disabled={!rating || busy} onClick={submit}>{busy ? 'Sending…' : 'Send rating'}</Button>
        {editing && <Button size="lg" variant="field" onClick={() => setEditing(false)}>Cancel</Button>}
      </div>
    </section>
  );
}

const Star = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z" /></svg>
);
