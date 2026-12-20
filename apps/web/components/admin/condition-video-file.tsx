'use client';

import type { ConditionVideoDTO, ConditionVideoLinks, HandoverType } from '@valleyride/shared';
import { useState } from 'react';
import { Icon } from '@/components/brand/icon';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api-client';
import { formatDateTime, formatDay } from '@/lib/format';

/** Staff: watch or download an uploaded condition video before it is deleted. Shows nothing if it never was uploaded. */
export function ConditionVideoFile({ bookingId, type, video, returnBy }: { bookingId: string; type: HandoverType; video: ConditionVideoDTO; returnBy?: string }) {
  const [watch, setWatch] = useState<{ url: string; of: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = video.file;
  if (!file) return null;
  const label = type === 'PICKUP' ? 'Pickup video' : 'Return video';
  if (!file.available) return <p className="m-0 text-sm text-muted">{label} uploaded {formatDateTime(file.uploadedAt)}, deleted on {formatDay(file.deletesAt)}.</p>;

  // Links are short-lived, so a fresh one is fetched on each click.
  async function open(action: 'watch' | 'download') {
    setBusy(true); setError(null);
    try {
      const links = await api.get<ConditionVideoLinks>(`/admin/bookings/${bookingId}/condition-video/${type.toLowerCase()}`);
      if (action === 'watch') setWatch({ url: links.watchUrl, of: file!.uploadedAt });
      else window.location.assign(links.downloadUrl);
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not open the video'); } finally { setBusy(false); }
  }
  const playing = watch?.of === file.uploadedAt ? watch.url : null; // a newer upload closes the old one

  // The pickup video is needed at return, so a rental that outlasts it needs a copy.
  const gone = !!returnBy && returnBy > file.deletesAt;

  return (
    <div className="flex flex-col gap-3 rounded-[20px] bg-field p-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="min-w-0 flex-1 text-[15px]">{label} · {formatDateTime(file.uploadedAt)} · {Math.max(1, Math.round(file.sizeBytes / 1024 / 1024))} MB<span className="block text-sm text-muted">Deleted automatically on {formatDateTime(file.deletesAt)}. Download it to keep a copy.</span></span>
        {!playing && <Button size="sm" variant="secondary" disabled={busy} onClick={() => open('watch')}>Watch</Button>}
        <Button size="sm" disabled={busy} onClick={() => open('download')}><Icon name="download" size={18} />Download</Button>
      </div>
      {gone && <p className="m-0 rounded-2xl bg-orange-tint px-4 py-3 text-[15px] text-orange-ink">The bike comes back on {formatDay(returnBy!)}, after this video is deleted. Download it now and keep it until the return.</p>}
      {playing && <video key={playing} src={playing} controls autoPlay muted playsInline className="max-h-[70vh] w-full rounded-2xl bg-ink" onError={() => { setWatch(null); setError("This browser can't play this video. Download it to watch."); }} />}
      {error && <p role="alert" className="m-0 text-sm text-orange-ink">{error}</p>}
    </div>
  );
}
