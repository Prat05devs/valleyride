import { Icon } from '@/components/brand/icon';
import { cn } from '@/lib/utils';

/**
 * Owner, 22 December 2026: riders may pay before staff approve their papers. They are told plainly what happens: the
 * desk approves the originals before pickup, and if that isn't possible there is no bike and the money goes back.
 */
export function DocsApprovalNote({ className }: { className?: string }) {
  return (
    <div role="note" className={cn('flex items-start gap-3 rounded-[22px] bg-orange-tint p-4 text-[15px] text-orange-ink', className)}>
      <Icon name="idcard" />
      <span><b className="font-medium">Our team hasn&apos;t approved your driving licence and ID yet.</b> You can still pay. Bring the originals to the Dorm Hub desk: we approve them there before pickup. If they can&apos;t be approved, we don&apos;t hand over the bike and we refund everything you paid.</span>
    </div>
  );
}
