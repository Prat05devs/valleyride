'use client';

import type { ModelDemandDTO } from '@valleyride/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import { cn } from '@/lib/utils';

/**
 * "3 of 5 on rent now · 1 more going out in 24 hours": live counts from bookings, for every model in the fleet
 * including ones added later. Shows nothing when no bike of this model is out or booked, so it is never made up.
 */
export function DemandLine({ modelId, className }: { modelId: string; className?: string }) {
  const { data } = useQuery({ queryKey: ['fleet-demand'], queryFn: () => api.get<ModelDemandDTO[]>('/fleet/demand'), staleTime: 60_000, refetchInterval: 60_000 });
  const d = data?.find((x) => x.vehicleModelId === modelId);
  if (!d || (d.onRideNow === 0 && d.goingOutNext24h === 0)) return null;
  const parts = [
    d.onRideNow > 0 && `${d.onRideNow} of ${Math.max(d.units, d.onRideNow)} on rent now`,
    d.goingOutNext24h > 0 && `${d.goingOutNext24h}${d.onRideNow > 0 ? ' more' : ''} going out in the next 24 hours`,
  ].filter(Boolean);
  return <span className={cn('inline-flex items-center gap-2 text-sm text-orange-ink', className)}><span className="h-2 w-2 shrink-0 rounded-full bg-orange" />{parts.join(' · ')}</span>;
}
