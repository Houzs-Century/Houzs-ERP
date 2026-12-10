import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';

/** companies.code of 2990's Home. */
export const POS_2990_COMPANY_CODE = '2990';

/** Which commission scheme an HR page shows. */
export type HrScheme = 'pos2990' | 'houzs';

/** owner 2026-12-09 (his pick B): 2990's commission lives in 2990's POS and
 *  Houzs keeps its own. The pick follows the company the SERVER is acting as,
 *  so a switcher choice it refused never opens 2990's pay. `scheme` is null
 *  while that is not known yet. */
export function useHrScheme(): { scheme: HrScheme | null; error: string | null } {
  const companies = useQuery({
    queryKey: ['companies'],
    queryFn: () => api.get<{ activeCompanyCode: string | null }>('/api/companies'),
    staleTime: 300_000,
  });
  if (companies.error) return { scheme: null, error: companies.error.message };
  if (!companies.data) return { scheme: null, error: null };
  return {
    scheme: companies.data.activeCompanyCode === POS_2990_COMPANY_CODE ? 'pos2990' : 'houzs',
    error: null,
  };
}
