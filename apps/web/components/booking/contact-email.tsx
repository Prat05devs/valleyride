'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Icon } from '@/components/brand/icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, ApiError } from '@/lib/api-client';
import type { SessionUser } from '@/lib/auth';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Checkout step 1: the account's mobile number and an email (required to pay), with an unticked box for news. */
export function ContactEmail({ me }: { me: SessionUser }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState(me.email ?? '');
  const [news, setNews] = useState(!!me.marketingOk);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setEmail(me.email ?? ''); setNews(!!me.marketingOk); }, [me.email, me.marketingOk]);
  const valid = EMAIL.test(email.trim());
  const changed = email.trim().toLowerCase() !== (me.email ?? '').toLowerCase() || news !== !!me.marketingOk;

  async function save() {
    setBusy(true); setError(null);
    try { await api.patch('/me', { email: email.trim(), marketingOk: news }); await qc.invalidateQueries({ queryKey: ['me'] }); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not save your email'); } finally { setBusy(false); }
  }

  return (
    <div className="flex flex-col gap-3 rounded-[22px] bg-field p-4">
      <span className="text-[15px]">Mobile: <b className="font-medium">{me.phone.replace(/^\+91(\d{5})(\d{5})$/, '+91 $1 $2')}</b></span>
      <label className="label">Email (needed to pay)
        <span className="flex flex-wrap gap-2">
          <Input type="email" autoComplete="email" inputMode="email" className="h-12 min-w-0 flex-[1_1_240px] bg-surface" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
          <Button type="button" className="h-12" disabled={busy || !valid || !changed} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</Button>
        </span>
      </label>
      <label className="flex cursor-pointer items-center gap-3 text-[15px]">
        <input type="checkbox" checked={news} onChange={() => setNews(!news)} className="h-5 w-5 flex-none accent-ink" />Send me Valley Ride news and offers by email
      </label>
      {email && !valid && <span className="text-sm text-orange-ink">Enter a valid email address.</span>}
      {me.email && !changed && <span role="status" className="flex items-center gap-2 text-sm"><Icon name="check" size={16} />Email saved</span>}
      {error && <span role="alert" className="text-sm text-orange-ink">{error}</span>}
    </div>
  );
}
