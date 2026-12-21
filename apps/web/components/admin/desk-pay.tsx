'use client';

import type { BookingDTO } from '@valleyride/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Panel } from '@/components/admin/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCountdown } from '@/hooks/use-countdown';
import { api, ApiError } from '@/lib/api-client';
import { formatPaise } from '@/lib/format';
import { newIdempotencyKey } from '@/lib/hold';

/**
 * Cash or UPI at the desk for a bike the rider has just held on the website (owner, 21 December 2026). Recording it
 * confirms the booking, and the rider's phone moves on to the booking page by itself.
 */
export function DeskPay({ booking: b, who, onPaid }: { booking: BookingDTO; who?: React.ReactNode; onPaid?: () => void }) {
  const qc = useQueryClient();
  const hold = useCountdown(b.holdExpiresAt);
  const [method, setMethod] = useState<'CASH' | 'UPI' | null>(null);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(newIdempotencyKey); // a double click records the money once

  async function record() {
    setBusy(true); setError(null);
    try {
      await api.post(`/admin/bookings/${b.id}/desk-payment`, { method, reference: reference.trim() || undefined }, { idempotencyKey: key });
      await qc.invalidateQueries({ queryKey: ['admin'] });
      onPaid?.();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not record the payment'); } finally { setBusy(false); }
  }

  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="min-w-0"><span className="block text-[22px] font-medium tracking-[1px]">{b.code}</span>{who && <span className="text-sm text-muted">{who}</span>}</span>
        <span className="text-right"><span className="block text-[22px] font-medium">{formatPaise(b.totalPaise, true)}</span><span className="text-sm text-muted">rent {formatPaise(b.totalPaise - b.depositPaise, true)} + deposit {formatPaise(b.depositPaise, true)} · held {hold.text}</span></span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {(['CASH', 'UPI'] as const).map((m) => (
          <Button key={m} size="sm" variant={method === m ? 'default' : 'field'} aria-pressed={method === m} onClick={() => setMethod(m)}>{m === 'CASH' ? 'Cash' : 'UPI'}</Button>
        ))}
        {method === 'UPI' && <Input aria-label="UPI reference (optional)" placeholder="UPI reference (optional)" value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} className="h-11 max-w-[240px]" />}
        <Button size="sm" className="ml-auto" disabled={!method || busy || hold.seconds === 0} onClick={() => void record()}>
          {busy ? 'Saving…' : method ? `${formatPaise(b.totalPaise, true)} received ${method === 'UPI' ? 'by UPI' : 'in cash'}` : 'Choose cash or UPI'}</Button>
      </div>
      {error && <p role="alert" className="m-0 text-sm text-orange-ink">{error}</p>}
    </Panel>
  );
}
