import type { getSupabaseService } from '../../db/supabase';
import { paginateAll } from './paginate-all';

type Sb = ReturnType<typeof getSupabaseService>;

type WarehouseRow = { id: string; code: string; name: string; is_active: boolean };

/** One warehouse as contract endpoint 3 (`listWarehouses`) sends it. */
export type TmsWarehouse = { id: string; code: string; name: string; isActive: boolean };

/**
 * The company's warehouses, active and inactive, ordered by code. A failed or
 * truncated read is a failure, never a short list.
 */
export async function readCompanyWarehouses(
  sb: Sb,
  companyId: number,
): Promise<{ ok: true; warehouses: TmsWarehouse[] } | { ok: false; message: string }> {
  const read = await paginateAll<WarehouseRow>((from, to) =>
    sb.from('warehouses')
      .select('id, code, name, is_active')
      .eq('company_id', companyId)
      .order('code', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to));
  if (read.error || read.truncated || !read.data) return { ok: false, message: 'Could not read the warehouses' };
  return {
    ok: true,
    warehouses: read.data.map((w) => ({ id: w.id, code: w.code, name: w.name, isActive: w.is_active })),
  };
}
