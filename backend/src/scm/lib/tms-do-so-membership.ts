import type { getSupabaseService } from '../../db/supabase';
import { scopeToCompanyId } from './companyScope';
import { chunkIn, paginateAll } from './paginate-all';

type Sb = ReturnType<typeof getSupabaseService>;
type Failed = { ok: false; message: string };

const broken = (r: { error: unknown; truncated: boolean }) => Boolean(r.error) || r.truncated;

/**
 * Which SOs a DO belongs to, for TMS contract endpoints 1 and 2. One DO can carry
 * goods of several SOs of one customer. A DO belongs to every SO one of its lines
 * comes from (`delivery_order_items.so_item_id` to `mfg_sales_order_items.doc_no`).
 * The header `so_doc_no` counts only for a DO none of whose lines names an SO item.
 * Same rule as `resolveDoSourceSos`, but a failed or truncated read is reported,
 * never treated as "no SO". Every read carries company_id.
 */
export async function soNumbersOfDos(
  sb: Sb,
  companyId: number,
  dos: ReadonlyArray<{ id: string; so_doc_no: string | null }>,
): Promise<{ ok: true; byDo: Map<string, string[]> } | Failed> {
  const lines = await chunkIn<{ delivery_order_id: string; so_item_id: string }>(dos.map((d) => d.id), (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id, so_item_id'), companyId)
      .in('delivery_order_id', batch)
      .not('so_item_id', 'is', null)
      .order('id', { ascending: true })
      .range(from, to));
  if (broken(lines)) return { ok: false, message: 'Could not read the DO lines' };

  const items = await chunkIn<{ id: string; doc_no: string }>([...new Set(lines.data.map((l) => l.so_item_id))], (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no'), companyId)
      .in('id', batch)
      .order('id', { ascending: true })
      .range(from, to));
  if (broken(items)) return { ok: false, message: 'Could not read the SO lines' };
  const docByItem = new Map(items.data.map((i) => [i.id, i.doc_no]));

  const linked = new Map<string, Set<string>>();
  for (const l of lines.data) {
    const docs = linked.get(l.delivery_order_id) ?? new Set<string>();
    const doc = docByItem.get(l.so_item_id);
    if (doc) docs.add(doc);
    linked.set(l.delivery_order_id, docs);
  }
  const byDo = new Map<string, string[]>();
  for (const d of dos) {
    const docs = linked.get(d.id);
    byDo.set(d.id, docs ? [...docs].sort() : d.so_doc_no ? [d.so_doc_no] : []);
  }
  return { ok: true, byDo };
}

/**
 * The ids of the DOs that belong to one SO of this company, by the rule of
 * `soNumbersOfDos`: DOs with a line of this SO, plus postage DOs whose header
 * names it and none of whose lines names an SO item. The caller still filters
 * the DOs it reads (postage only).
 */
export async function doIdsOfSo(sb: Sb, companyId: number, soDocNo: string): Promise<{ ok: true; doIds: Set<string> } | Failed> {
  const soItems = await paginateAll<{ id: string }>((from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id'), companyId)
      .eq('doc_no', soDocNo)
      .order('id', { ascending: true })
      .range(from, to));
  if (broken(soItems) || !soItems.data) return { ok: false, message: 'Could not read the SO lines' };

  const linked = await chunkIn<{ delivery_order_id: string }>(soItems.data.map((i) => i.id), (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id'), companyId)
      .in('so_item_id', batch)
      .order('id', { ascending: true })
      .range(from, to));
  if (broken(linked)) return { ok: false, message: 'Could not read the DO lines' };
  const doIds = new Set(linked.data.map((l) => l.delivery_order_id));

  const byHeader = await paginateAll<{ id: string }>((from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id'), companyId)
      .eq('so_doc_no', soDocNo)
      .eq('delivery_type', 'POSTAGE')
      .order('id', { ascending: true })
      .range(from, to));
  if (broken(byHeader) || !byHeader.data) return { ok: false, message: 'Could not read the DOs' };
  const headerOnly = byHeader.data.map((d) => d.id).filter((doId) => !doIds.has(doId));

  const withSoLines = await chunkIn<{ delivery_order_id: string }>(headerOnly, (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id'), companyId)
      .in('delivery_order_id', batch)
      .not('so_item_id', 'is', null)
      .order('id', { ascending: true })
      .range(from, to));
  if (broken(withSoLines)) return { ok: false, message: 'Could not read the DO lines' };
  const belongElsewhere = new Set(withSoLines.data.map((l) => l.delivery_order_id));
  for (const doId of headerOnly) if (!belongElsewhere.has(doId)) doIds.add(doId);
  return { ok: true, doIds };
}
