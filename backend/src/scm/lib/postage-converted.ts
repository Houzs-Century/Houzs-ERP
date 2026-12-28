import type { getSupabaseService } from '../../db/supabase';
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';

type Sb = ReturnType<typeof getSupabaseService>;

/** Which of these SOs staff converted to postage. Null when they cannot be read. */
export async function convertedSos(sb: Sb, companyId: number, docNos: readonly string[]): Promise<Set<string> | null> {
  const r = await chunkIn<{ doc_no: string }>([...docNos], (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no'), companyId).in('doc_no', batch).not('postage_converted_at', 'is', null).order('doc_no').range(from, to));
  return r.error || r.truncated ? null : new Set(r.data.map((s) => s.doc_no));
}
