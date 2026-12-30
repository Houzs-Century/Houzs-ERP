import type { getSupabaseService } from '../../db/supabase';
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';
import type { PostageAddressStatus } from './postage-customer-reply';
import type { ParcelAddress } from './postage-parcel-address';

type Sb = ReturnType<typeof getSupabaseService>;

/** `address`: the parcel's own address, null for the SO's. `toUpdate`: the customer's reply asks for another address and staff have not handled it. `version`: of the SO when it was read. */
export type ConvertedSo = { address: ParcelAddress | null; toUpdate: boolean; version: number };

/** Why an SO with `toUpdate` cannot go by post yet. */
export const addressToUpdate = (soNumber: string): string => `The customer of ${soNumber} replied with another address. Press Update address on it first.`;

/** The SOs among these that are converted to postage. Null when they cannot be read. */
export async function convertedSos(sb: Sb, companyId: number, docNos: readonly string[]): Promise<Map<string, ConvertedSo> | null> {
  const r = await chunkIn<{ doc_no: string; postage_address: ParcelAddress | null; postage_address_status: PostageAddressStatus | null; version: number | string | null }>([...docNos], (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, version, postage_address, postage_address_status'), companyId).in('doc_no', batch).not('postage_converted_at', 'is', null).order('doc_no').range(from, to));
  return r.error || r.truncated ? null : new Map(r.data.map((s) => [s.doc_no, { address: s.postage_address ?? null, toUpdate: s.postage_address_status === 'TO_UPDATE', version: Number(s.version ?? 1) }]));
}
