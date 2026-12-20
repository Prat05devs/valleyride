'use client';

import { VIDEO_RESEND_REASONS, type ConditionVideoDTO, type HandoverType } from '@valleyride/shared';
import { useState } from 'react';
import { ConditionVideoFile } from '@/components/admin/condition-video-file';
import { Panel } from '@/components/admin/ui';
import { Icon } from '@/components/brand/icon';
import { ConditionVideoUpload } from '@/components/condition-video-upload';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api-client';
import { PHONE_DISPLAY } from '@/lib/legal';
import { formatTime } from '@/lib/format';

const CHECK = [
  'All four sides of the bike are visible, and the number plate is readable',
  'Existing scratches or dents are shown (add them to the marks)',
];

/**
 * The desk's side of the condition video (design §7): the rider uploads it on their booking page, or staff upload it
 * here; staff watch it and answer, and the rider's page updates within seconds. WhatsApp is the way round when an
 * upload fails. Uploaded videos are deleted after 10 days, so staff can download a copy.
 */
export function ConditionVideoPanel({ step = '', bookingId, type, video, riderWhatsapp, code, returnBy, onChange, disabled }: {
  step?: string; bookingId: string; type: HandoverType; video: ConditionVideoDTO; riderWhatsapp: string | null; code: string; returnBy?: string;
  onChange: () => void; disabled?: string;
}) {
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(action: 'CONFIRM' | 'RESEND' | 'STAFF_RECORDED') {
    setBusy(action); setError(null);
    try { await api.post(`/admin/bookings/${bookingId}/condition-video`, { handoverType: type, action, note: action === 'RESEND' ? reason : undefined, uploadedAt: action === 'CONFIRM' && video.file?.available ? video.file.uploadedAt : undefined }); setReason(null); onChange(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not save'); onChange(); } finally { setBusy(null); }
  }

  return (
    <Panel title={`${step}${type === 'PICKUP' ? 'Pickup' : 'Return'} video`}
      action={<span className="text-sm text-muted">Or on WhatsApp: {riderWhatsapp ? riderWhatsapp.replace(/^\+91(\d{5})(\d{5})$/, '+91 $1 $2') : 'the rider'} to {PHONE_DISPLAY} · {code}</span>}>
      <ConditionVideoFile bookingId={bookingId} type={type} video={video} returnBy={returnBy} />
      {video.status === 'CONFIRMED' ? (
        <div role="status" className="flex flex-wrap items-center gap-2.5 rounded-[20px] bg-field px-4 py-3.5 text-[15px]">
          <Icon name="check" />Checked{video.confirmedBy ? ` by ${video.confirmedBy}` : ''}{video.confirmedAt ? ` at ${formatTime(video.confirmedAt)}` : ''}{video.note ? ` · ${video.note}` : ''}
          <button type="button" className="ml-auto text-sm underline" disabled={!!busy || !!disabled} onClick={() => setReason(VIDEO_RESEND_REASONS[0])}>Ask again</button>
        </div>
      ) : (
        <>
          {disabled ? <p className="m-0 text-[15px] text-muted">{disabled}</p> : (
            <>
              <p className="m-0 text-[15px] text-muted">{video.file?.available ? 'Watch the video, then check:' : 'Waiting for the rider to upload the video from their booking page. You can also record it here, or check it in the WhatsApp chat. Look for:'}</p>
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[15px]">{[...CHECK, ...(type === 'PICKUP' ? ['The rider is shown with the bike'] : [])].map((c) => <li key={c} className="flex gap-2"><span aria-hidden="true">·</span>{c}</li>)}</ul>
              {video.status === 'RESEND' && <p className="m-0 text-sm text-orange-ink">Asked to send again: {video.note}{video.updatedAt ? ` (${formatTime(video.updatedAt)})` : ''}</p>}
              <ConditionVideoUpload bookingId={bookingId} type={type} again={!!video.file?.available} onDone={onChange} />
              <div className="flex flex-wrap gap-2">
                <Button disabled={!!busy} onClick={() => act('CONFIRM')}>{busy === 'CONFIRM' ? 'Saving…' : 'Video received and checked'}</Button>
                <Button variant="field" disabled={!!busy} onClick={() => setReason(reason ? null : VIDEO_RESEND_REASONS[0])}>Ask to send again</Button>
                <Button variant="ghost" disabled={!!busy} onClick={() => act('STAFF_RECORDED')}>Recorded by staff, not uploaded</Button>
              </div>
            </>
          )}
        </>
      )}
      {reason !== null && !disabled && (
        <div className="flex flex-col gap-2 rounded-[20px] bg-field p-3.5">
          <span className="text-sm">What should the rider fix? They see this at once.</span>
          <div className="flex flex-wrap gap-2">{VIDEO_RESEND_REASONS.map((r) => (
            <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)} className={`h-10 rounded-full px-4 text-sm ${reason === r ? 'bg-ink text-surface' : 'bg-surface'}`}>{r}</button>
          ))}</div>
          <Button className="self-start" variant="tint" disabled={!!busy} onClick={() => act('RESEND')}>{busy === 'RESEND' ? 'Sending…' : 'Send to the rider'}</Button>
        </div>
      )}
      {error && <p role="alert" className="m-0 text-sm text-orange-ink">{error}</p>}
    </Panel>
  );
}
