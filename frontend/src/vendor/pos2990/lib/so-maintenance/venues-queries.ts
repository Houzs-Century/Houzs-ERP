import { useQuery } from '@tanstack/react-query';
import { authedFetch } from '../apiClient';

/** A showroom or fair venue, as 2990's POS reads it. */
export type VenueRow = {
  id: string;
  name: string;
  address: string | null;
  active: boolean;
  created_at: string;
};

/** 2990's venues, read the way 2990's apps/pos/src/lib/so-maintenance/venues-queries.ts does. */
export function useVenues(opts?: { includeInactive?: boolean }) {
  const includeInactive = opts?.includeInactive ?? false;
  return useQuery({
    queryKey: ['pos2990', 'venues', includeInactive],
    staleTime: 60_000,
    queryFn: () => authedFetch<{ venues: VenueRow[] }>(
      `/venues${includeInactive ? '?active=false' : ''}`,
    ).then((r) => r.venues),
  });
}
