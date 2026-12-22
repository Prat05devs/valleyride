'use client';

import { RELATIONSHIPS, checkinSchema, type CheckinDTO, type CheckinInput } from '@valleyride/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Icon } from '@/components/brand/icon';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { api, ApiError } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import { DocsApprovalNote } from '@/components/booking/docs-approval-note';

const PLACES = ['Mussoorie', 'Rishikesh', 'Chakrata', 'Dhanaulti', 'Kanatal', 'Auli', 'Dehradun city'];
const digits = (p?: string | null) => (p ?? '').replace(/^\+91/, '').replace(/\D/g, '').slice(0, 10);
const e164 = (d: string) => `+91${d}`;

type Form = {
  fullName: string; fatherName: string; whatsappSame: boolean; whatsapp: string; permanentAddress: string;
  emName: string; emPhone: string; emRel: (typeof RELATIONSHIPS)[number]; arrivingFrom: string;
  atDormHub: boolean | null; roomNo: string; stayName: string; destination: string;
};

function initial(d: CheckinDTO, mobile: string): Form {
  const v: Partial<CheckinInput> = d.details ?? d.prefill;
  const wa = digits(v.whatsappPhone);
  return {
    fullName: v.fullName ?? '', fatherName: v.fatherName ?? '', whatsappSame: !wa || wa === digits(mobile), whatsapp: wa,
    permanentAddress: v.permanentAddress ?? '', emName: v.emergencyContact?.name ?? '', emPhone: digits(v.emergencyContact?.phone),
    emRel: v.emergencyContact?.relationship ?? 'Family', arrivingFrom: v.arrivingFrom ?? '',
    atDormHub: v.stay ? v.stay.type === 'DORM_HUB' : null, roomNo: v.stay?.type === 'DORM_HUB' ? v.stay.roomNo : '',
    stayName: v.stay?.type === 'OTHER' ? v.stay.name : '', destination: v.destination ?? '',
  };
}

/**
 * The rental slip's customer section, in the slip's order (owner's decision 2). Father's name is optional; "Staying
 * at Dorm Hub?" asks for the room number, otherwise where the rider is staying. Riders fill it after paying; staff
 * fill or correct it with the rider at the desk (`staff`).
 */
/** `submitLabel` and `docsNext` let checkout reuse the form before payment (step 1) and come back after Documents. */
export function CheckinForm({ bookingId, mobile, staff, onSaved, submitLabel, docsNext }: { bookingId: string; mobile: string; staff?: boolean; onSaved?: (d: CheckinDTO) => void; submitLabel?: string; docsNext?: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['checkin', bookingId], queryFn: () => api.get<CheckinDTO>(`/bookings/${bookingId}/checkin`) });
  const [f, setF] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (q.data && !f) setF(initial(q.data, mobile)); }, [q.data, f, mobile]);

  if (q.error) return <p role="alert" className="text-orange-ink">{(q.error as Error).message}</p>;
  if (!f || !q.data) return <p className="text-muted">Loading…</p>;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setF({ ...f, [k]: v }); setSaved(false); };

  const body: CheckinInput = {
    fullName: f.fullName.trim(), fatherName: f.fatherName.trim() || undefined,
    whatsappPhone: e164(f.whatsappSame ? digits(mobile) : f.whatsapp), permanentAddress: f.permanentAddress.trim(),
    emergencyContact: { name: f.emName.trim(), phone: e164(f.emPhone), relationship: f.emRel },
    arrivingFrom: f.arrivingFrom.trim(),
    stay: f.atDormHub ? { type: 'DORM_HUB', roomNo: f.roomNo.trim() } : { type: 'OTHER', name: f.stayName.trim() },
    destination: f.destination.trim(),
  };
  const check = checkinSchema.safeParse(body);
  const problem = f.atDormHub === null ? 'Tell us whether you are staying at Dorm Hub.' : check.success ? null : check.error.issues[0]?.message;
  const missing = q.data.missing.filter((m) => m !== 'DETAILS');

  async function save() {
    setBusy(true); setError(null);
    try {
      const d = await api.put<CheckinDTO>(`${staff ? '/admin' : ''}/bookings/${bookingId}/checkin`, body);
      qc.setQueryData(['checkin', bookingId], d);
      qc.invalidateQueries({ queryKey: ['handover', bookingId] });
      setSaved(true); onSaved?.(d);
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not save'); } finally { setBusy(false); }
  }

  const choice = (on: boolean, label: string, onClick: () => void) => (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn('h-11 rounded-full px-[18px] text-[15px]', on ? 'bg-ink text-surface' : 'bg-field')}>{label}</button>
  );
  const phone = (value: string, onChange: (v: string) => void, label: string) => (
    <label className="label">{label}
      <span className="flex items-center gap-2 rounded-[22px] bg-field pl-4"><span className="text-muted">+91</span>
        <input inputMode="numeric" autoComplete="tel-national" value={value} onChange={(e) => onChange(digits(e.target.value))} className="h-14 min-w-0 flex-1 border-0 bg-transparent text-base outline-none" /></span>
    </label>
  );

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-3.5 rounded-sheet bg-surface p-7">
        <h2 className="m-0 text-2xl font-normal">About you</h2>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-3">
          <label className="label">Full name, as on the licence<Input className="h-14" value={f.fullName} onChange={(e) => set('fullName', e.target.value)} autoComplete="name" /></label>
          <label className="label">Father&apos;s name <span className="text-muted">(optional)</span><Input className="h-14" value={f.fatherName} onChange={(e) => set('fatherName', e.target.value)} /></label>
        </div>
        <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-[18px] bg-field px-4 text-base">
          <input type="checkbox" checked={f.whatsappSame} onChange={() => set('whatsappSame', !f.whatsappSame)} className="h-[22px] w-[22px] accent-ink" />
          WhatsApp on my mobile number {mobile.replace(/^\+91(\d{5})(\d{5})$/, '+91 $1 $2')}
        </label>
        {!f.whatsappSame && phone(f.whatsapp, (v) => set('whatsapp', v), 'WhatsApp number')}
        <label className="label">Permanent address<Textarea value={f.permanentAddress} onChange={(e) => set('permanentAddress', e.target.value)} autoComplete="street-address" placeholder="House, street, city, state, PIN" /></label>
        <span className="text-base">Emergency contact</span>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-3">
          <label className="label">Name<Input className="h-14" value={f.emName} onChange={(e) => set('emName', e.target.value)} /></label>
          {phone(f.emPhone, (v) => set('emPhone', v), 'Mobile')}
        </div>
        <div className="flex flex-wrap gap-2">{RELATIONSHIPS.map((r) => <span key={r}>{choice(f.emRel === r, r, () => set('emRel', r))}</span>)}</div>
      </section>

      <section className="flex flex-col gap-3.5 rounded-sheet bg-surface p-7">
        <h2 className="m-0 text-2xl font-normal">Your trip</h2>
        <label className="label">Arriving from<Input className="h-14" value={f.arrivingFrom} onChange={(e) => set('arrivingFrom', e.target.value)} placeholder="City you are coming from" /></label>
        <span className="text-base">Are you staying at Dorm Hub?</span>
        <div className="flex gap-2">{choice(f.atDormHub === true, 'Yes', () => set('atDormHub', true))}{choice(f.atDormHub === false, 'No', () => set('atDormHub', false))}</div>
        {f.atDormHub === true && <label className="label">Room number<Input className="h-14 max-w-[240px]" value={f.roomNo} onChange={(e) => set('roomNo', e.target.value)} /></label>}
        {f.atDormHub === false && <label className="label">Where are you staying?<Input className="h-14" value={f.stayName} onChange={(e) => set('stayName', e.target.value)} placeholder="Hotel, homestay or address" /></label>}
        <label className="label">Where do you plan to ride?<Input className="h-14" value={f.destination} onChange={(e) => set('destination', e.target.value)} /></label>
        <div className="flex flex-wrap gap-2">{PLACES.map((p) => (
          <button key={p} type="button" onClick={() => set('destination', f.destination.includes(p) ? f.destination : [f.destination.trim(), p].filter(Boolean).join(', '))}
            className="h-10 rounded-full bg-field px-4 text-sm">{p}</button>
        ))}</div>
      </section>

      {/* Checkout (docsNext) shows the documents in its own step 1; elsewhere they are shown here. */}
      {!staff && !docsNext && (
        <section className="flex flex-col gap-3 rounded-sheet bg-surface p-7">
          <h2 className="m-0 text-2xl font-normal">Documents</h2>
          {missing.length === 0
            ? q.data.documentsApproved ? <div className="flex items-center gap-3 rounded-[22px] bg-field p-4"><Icon name="check" />Driving licence and ID proof are approved. Bring the originals to the desk.</div> : <DocsApprovalNote />
            : <Link href={docsNext ? `/account/documents?next=${encodeURIComponent(docsNext)}` : '/account/documents'} className="flex items-center gap-3 rounded-[22px] bg-orange-tint p-4 text-orange-ink"><Icon name="idcard" />
                Add {missing.map((m) => (m === 'DL' ? 'your driving licence' : 'an ID proof (Aadhaar or passport)')).join(' and ')}</Link>}
        </section>
      )}

      {(error || (problem && f.fullName)) && <p role="alert" className="m-0 rounded-[20px] bg-orange-tint px-4 py-3 text-sm text-orange-ink">{error ?? problem}</p>}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {saved && <span role="status" className="flex items-center gap-2 text-[15px]"><Icon name="check" size={18} />Saved</span>}
        <Button size="lg" disabled={busy || !!problem} onClick={save}>{busy ? 'Saving…' : q.data.details ? 'Save changes' : submitLabel ?? 'Complete check-in'}</Button>
      </div>
    </div>
  );
}
