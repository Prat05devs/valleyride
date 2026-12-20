'use client';

import { useQuery } from '@tanstack/react-query';
import { Icon } from '@/components/brand/icon';
import { SiteHeader } from '@/components/layout/site-header';
import { api, ApiError } from '@/lib/api-client';
import { formatDateTime, formatPaise } from '@/lib/format';
import { PHONE_DISPLAY, WHATSAPP_URL } from '@/lib/legal';

interface SlipVerify {
  genuine: boolean; current: boolean; code: string; slipNo: number | null; rider: string | null; model: string; registrationNo: string | null;
  startAt: string; endAt: string; rentPaise: number; depositPaise: number; stage: 'PAID' | 'SIGNED' | 'RETURNED'; sealId: string;
}
const STAGE: Record<SlipVerify['stage'], string> = { PAID: 'Paid, not yet picked up', SIGNED: 'Signed at pickup, on a ride', RETURNED: 'Returned and settled' };

/**
 * Asks the API whether the seal printed on a slip matches what Valley Ride issued (Ed25519, apps/api/src/modules/slip).
 * Fetched from the browser so the API's rate limit counts each visitor, not this web server. Shows only what is
 * already printed on the slip, with the rider's name shortened.
 */
export function SlipCheck({ code, stage, seal }: { code: string; stage: string; seal: string }) {
  const valid = /^VR-[A-Z0-9]{4,8}$/.test(code) && /^(PAID|SIGNED|RETURNED)$/.test(stage) && seal.length > 10;
  const q = useQuery({
    queryKey: ['slip', code, stage, seal], enabled: valid, retry: false,
    queryFn: () => api.get<SlipVerify>(`/slips/${code}/verify?st=${encodeURIComponent(stage)}&s=${encodeURIComponent(seal)}`),
  });
  const notFound = !valid || (q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 422 || q.error.status === 400));
  const v = q.data;

  return (
    <div className="pb-10">
      <SiteHeader />
      <main className="mx-auto flex max-w-[640px] flex-col gap-4 px-4 pt-10 sm:px-6">
        <span className="text-[15px] text-muted">Rental slip check · {code}</span>
        {q.isLoading && valid ? <div className="rounded-card bg-surface p-7">Checking…</div>
          : notFound || (v && !v.genuine) ? (
            <section className="flex flex-col gap-3 rounded-card bg-orange-tint p-7 text-orange-ink">
              <h1 className="m-0 flex items-center gap-3 text-[32px] font-normal leading-[1.15]"><Icon name="x" />This slip could not be confirmed</h1>
              <p className="m-0 text-[17px] leading-[1.6]">The seal does not match a slip Valley Ride issued{v ? ' at this stage' : ''}. The paper may have been changed. Please call or WhatsApp us on <a href={WHATSAPP_URL} className="underline">{PHONE_DISPLAY}</a> with the booking reference before relying on it.</p>
            </section>
          ) : q.error ? (
            <section className="rounded-card bg-surface p-7 text-[17px]">We couldn&apos;t check the slip just now. Please try again in a minute.</section>
          ) : v && (
            <>
              <section className="flex flex-col gap-3 rounded-card bg-surface p-7">
                <h1 className="m-0 flex items-center gap-3 text-[32px] font-normal leading-[1.15]"><Icon name="check" />Genuine Valley Ride slip</h1>
                {!v.current && <p className="m-0 rounded-[18px] bg-orange-tint px-4 py-3 text-[15px] text-orange-ink">This copy is out of date. The rental is now: {STAGE[v.stage].toLowerCase()}. Ask for the latest slip.</p>}
                <p className="m-0 text-[15px] text-muted">{v.current ? STAGE[v.stage] : `Issued when: ${STAGE[stage as SlipVerify['stage']].toLowerCase()}`} · seal {v.sealId}</p>
              </section>
              <section className="flex flex-col gap-2 rounded-card bg-surface p-7 text-[17px]">
                <Row k="Slip no." v={v.slipNo != null ? String(v.slipNo) : '—'} />
                <Row k="Booking" v={v.code} />
                <Row k="Rider" v={v.rider ?? '—'} />
                <Row k="Vehicle" v={`${v.model}${v.registrationNo ? ` · ${v.registrationNo}` : ''}`} />
                <Row k="From" v={formatDateTime(v.startAt)} />
                <Row k="To" v={formatDateTime(v.endAt)} />
                <Row k="Rent paid" v={formatPaise(v.rentPaise, true)} />
                <Row k="Refundable deposit" v={formatPaise(v.depositPaise, true)} />
              </section>
            </>
          )}
      </main>
    </div>
  );
}

const Row = ({ k, v }: { k: string; v: string }) => <div className="flex justify-between gap-4 border-t border-line py-2 first:border-0"><span className="text-muted">{k}</span><span className="text-right">{v}</span></div>;
