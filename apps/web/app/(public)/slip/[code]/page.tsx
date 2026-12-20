import type { Metadata } from 'next';
import { SlipCheck } from './slip-check';

export const metadata: Metadata = { title: 'Check a rental slip · Valley Ride', robots: { index: false, follow: false } };

/** Where the QR code on every rental slip leads: anyone holding the paper can check it is genuine and current. */
export default async function SlipPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ st?: string; s?: string }> }) {
  const { code } = await params;
  const { st, s } = await searchParams;
  return <SlipCheck code={decodeURIComponent(code).toUpperCase()} stage={st ?? ''} seal={s ?? ''} />;
}
