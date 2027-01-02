import { paginateAll } from '../scm/lib/paginate-all';
import type { resolveRoles } from './rules';

type Sb = Parameters<typeof resolveRoles>[0];

/** How many lines of each merchant report are still undecided (not confirmed, not set aside). A report not in the map has none. */
export async function loadOpenLinesByBatch(
  sb: Sb, companyId: number,
): Promise<{ ok: true; openByBatch: Map<number, number> } | { ok: false; reason: string }> {
  const { data, error, truncated } = await paginateAll<{ batch_id: number }>((f, t) => sb
    .from('acc_settlement_rows').select('batch_id')
    .eq('company_id', companyId).is('confirmed_at', null).neq('bucket', 'IGNORED')
    .order('id').range(f, t));
  if (error) return { ok: false, reason: error.message };
  if (truncated) return { ok: false, reason: 'Too many undecided merchant report lines to count.' };
  const openByBatch = new Map<number, number>();
  for (const r of data ?? []) openByBatch.set(Number(r.batch_id), (openByBatch.get(Number(r.batch_id)) ?? 0) + 1);
  return { ok: true, openByBatch };
}
