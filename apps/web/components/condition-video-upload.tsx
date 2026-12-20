'use client';

import { MAX_VIDEO_BYTES, VIDEO_CONTENT_TYPES, type HandoverType } from '@valleyride/shared';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/brand/icon';
import { Button } from '@/components/ui/button';
import { ApiError, uploadWithProgress } from '@/lib/api-client';

const BY_EXT: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', '3gp': 'video/3gpp' };
const ACCEPT = 'video/*';

/** Phones sometimes leave the type empty or use an alias; fall back to the file's extension. */
function videoType(f: File) {
  const type = f.type.split(';')[0]!.toLowerCase();
  return (VIDEO_CONTENT_TYPES as readonly string[]).includes(type) ? type : BY_EXT[f.name.split('.').pop()?.toLowerCase() ?? ''];
}

/** Record or choose the condition video and upload it, with progress. Used by the rider and by staff at the desk. */
export function ConditionVideoUpload({ bookingId, type, again, onDone }: { bookingId: string; type: HandoverType; again?: boolean; onDone: () => void }) {
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => () => upload.current?.abort(), []);

  // While uploading: keep the phone's screen on (a locked phone stops the upload) and warn before leaving the page.
  const uploading = progress !== null;
  useEffect(() => {
    if (!uploading) return;
    let lock: WakeLockSentinel | undefined, over = false;
    navigator.wakeLock?.request('screen').then((l) => { if (over) void l.release(); else lock = l; }).catch(() => {}); // not supported, or low battery
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => { over = true; void lock?.release(); window.removeEventListener('beforeunload', warn); };
  }, [uploading]);

  async function send(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = ''; // choosing the same file again after an error must fire onChange
    if (!file) return;
    const contentType = videoType(file);
    if (!contentType) return setError('Please choose a video (MP4, MOV, WebM or 3GP).');
    if (file.size > MAX_VIDEO_BYTES) return setError(`That video is ${Math.round(file.size / 1024 / 1024)} MB; the limit is ${MAX_VIDEO_BYTES / 1024 / 1024} MB. Record a shorter one, or send it on WhatsApp.`);
    setError(null); setProgress(0);
    const ctrl = upload.current = new AbortController();
    try {
      await uploadWithProgress(`/bookings/${bookingId}/condition-video/${type.toLowerCase()}`, file, contentType, setProgress, ctrl.signal);
      onDone();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'ABORTED')) setError(e instanceof ApiError ? e.message : 'Could not upload the video');
    } finally { setProgress(null); }
  }

  if (progress !== null) {
    const pct = Math.round(progress * 100);
    return (
      <div className="flex flex-col gap-2 rounded-[20px] bg-field p-4 text-[15px]">
        <span className="flex items-center justify-between gap-3"><span role="status">{pct < 100 ? `Uploading the video… ${pct}%` : 'Saving the video…'}</span><button type="button" className="text-sm underline" onClick={() => upload.current?.abort()}>Cancel</button></span>
        <span role="progressbar" aria-label="Video upload" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-surface"><span className="block h-full rounded-full bg-ink" style={{ width: `${pct}%` }} /></span>
        <span className="text-sm text-muted">Keep this page open until it finishes.</span>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant={again ? 'field' : 'default'} onClick={() => camera.current?.click()}><Icon name="camera" size={18} />{again ? 'Record again' : 'Record video'}</Button>
        <Button type="button" variant="field" onClick={() => library.current?.click()}><Icon name="upload" size={18} />Choose a video</Button>
      </div>
      <input ref={camera} type="file" accept={ACCEPT} capture="environment" hidden aria-label="Record the condition video" onChange={(e) => void send(e.currentTarget)} />
      <input ref={library} type="file" accept={ACCEPT} hidden aria-label="Choose the condition video" onChange={(e) => void send(e.currentTarget)} />
      {error && <p role="alert" className="m-0 rounded-[20px] bg-orange-tint px-4 py-3 text-sm text-orange-ink">{error}</p>}
    </div>
  );
}
