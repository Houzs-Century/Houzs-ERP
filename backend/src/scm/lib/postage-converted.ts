import type { getSupabaseService } from '../../db/supabase';
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';
import type { ParcelAddress } from './postage-parcel-address';

type Sb = ReturnType<typeof getSupabaseService>;

/** The SOs among these that staff converted to postage, each with its own parcel address or null for the SO's address. Null when they cannot be read. */
export async function convertedSos(sb: Sb, companyId: number, docNos: readonly string[]): Promise<Map<string, ParcelAddress | null> | null> {
  const r = await chunkIn<{ doc_no: string; postage_address: ParcelAddress | null }>([...docNos], (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, postage_address'), companyId).in('doc_no', batch).not('postage_converted_at', 'is', null).order('doc_no').range(from, to));
  return r.error || r.truncated ? null : new Map(r.data.map((s) => [s.doc_no, s.postage_address ?? null]));
}
