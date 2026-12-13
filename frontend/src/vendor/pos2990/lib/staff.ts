import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './apiClient';

/** A pickable salesperson. */
export interface StaffOption {
  id: string;
  name: string;
}

/** 2990's pickable staff, as 2990's apps/pos/src/lib/staff.ts reads them:
 *  the company-scoped list, active only, by name. */
export function useAllStaff() {
  return useQuery<StaffOption[]>({
    queryKey: ['pos2990', 'staff', 'pickable'],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { staff } = await authedFetch<{ staff?: Array<{ id: string; name: string; active?: boolean }> }>('/staff/pickable');
      return (staff ?? [])
        .filter((s) => s.active !== false)
        .map((s) => ({ id: s.id, name: s.name }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
  });
}
