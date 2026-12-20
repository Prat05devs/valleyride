'use client';

import { RENTAL_TERMS, TERMS_VERSION } from '@valleyride/shared';
import { useState } from 'react';
import { cn } from '@/lib/utils';

/**
 * The ten terms of the client's rental slip, from packages/shared (the same text the slip PDF prints). `compact`
 * shows the first few with "Read all 10" for checkout and signing.
 */
export function RentalTerms({ compact, version = TERMS_VERSION, className }: { compact?: boolean; version?: string; className?: string }) {
  const [open, setOpen] = useState(!compact);
  const shown = open ? RENTAL_TERMS : RENTAL_TERMS.slice(0, 4);
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {shown.map((t, i) => (
          <li key={t.title} className="flex gap-3 text-[15px] leading-[1.45]">
            <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-field text-[13px]">{i + 1}</span>
            <span><span className="font-medium">{t.title}.</span> {t.text}</span>
          </li>
        ))}
      </ol>
      {compact && (
        <button type="button" onClick={() => setOpen(!open)} className="self-start text-[15px] underline underline-offset-4">
          {open ? 'Show fewer' : `Read all ${RENTAL_TERMS.length} terms`}
        </button>
      )}
      <span className="text-[13px] text-muted">Terms version {version}. They are printed on your rental slip.</span>
    </div>
  );
}
