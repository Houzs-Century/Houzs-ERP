import type { getSupabaseService } from '../../db/supabase';
import { DELIVERY_TYPES } from './delivery-type';
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';
import { postageLockRefusals } from './postage-goods-lock';
import { soNumbersOfDos } from './tms-do-so-membership';
import { cancelledRefusal, postageRefusals, type PostageRefusal } from './tms-postage-check';

export const MAX_DO_IDS = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSTAGE: (typeof DELIVERY_TYPES)[number] = 'POSTAGE';

export type PostageDoLine = {
  lineId: string;
  soNumber: string | null;
  itemCode: string;
  description: string | null;
  qty: number;
  uom: string;
  unitPriceSen: number;
};

export type PostageDoWithLines = {
  doId: string;
  doNumber: string;
  soNumbers: string[];
  status: string;
  warehouseId: string;
  lines: PostageDoLine[];
  cannotShip: PostageRefusal | null;
};

/** `ids=a,b,c` from the query string: 1 to 100 distinct UUIDs, or the reason it is refused. */
export function parseDoIds(raw: string | undefined): { ok: true; ids: string[] } | { ok: false; message: string } {
  const ids = [...new Set((raw ?? '').split(',').map((s) => s.trim()).filter(Boolean))];
  if (ids.length === 0) return { ok: false, message: 'ids is empty' };
  if (ids.length > MAX_DO_IDS) return { ok: false, message: `ids has ${ids.length} DOs, at most ${MAX_DO_IDS}` };
  const bad = ids.find((id) => !UUID.test(id));
  if (bad !== undefined) return { ok: false, message: `ids has a value that is not a DO id: ${bad}` };
  return { ok: true, ids };
}

type DoRow = { id: string; do_number: string; so_doc_no: string | null; status: string; on_hold: boolean; warehouse_id: string | null };
type LineRow = {
  id: string;
  delivery_order_id: string;
  so_item_id: string | null;
  item_code: string;
  item_group: string | null;
  description: string | null;
  qty: number;
  uom: string;
  unit_price_sen: number;
};

export type ReadResult = { ok: true; deliveryOrders: PostageDoWithLines[] } | { ok: false; message: string };

/**
 * Contract endpoint 1 (Houzs-TMS D15). Postage DOs of this company among `ids`, with their lines
 * and every SO each one belongs to (`soNumbersOfDos`, the rule endpoint 2 shares). An id that is
 * not a postage DO of this company is left out. A postage DO with no SO or no warehouse cannot be
 * answered in the contract's shape, so the read fails rather than guess. `cannotShip` is the
 * check endpoint 9 makes (`postageRefusals`), for a DRAFT, and it also names goods set aside for
 * another postage DO that waits for the courier; a cancelled DO cannot ship either.
 */
export async function readPostageDoLines(sb: ReturnType<typeof getSupabaseService>, companyId: number, ids: string[]): Promise<ReadResult> {
  const { data: doData, error: doErr } = await scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, so_doc_no, status, on_hold, warehouse_id'), companyId)
    .eq('delivery_type', POSTAGE)
    .in('id', ids);
  if (doErr) return { ok: false, message: 'Could not read the DO' };
  const dos = doData as DoRow[];
  if (dos.length === 0) return { ok: true, deliveryOrders: [] };

  const noWarehouse = dos.find((d) => !d.warehouse_id);
  if (noWarehouse) return { ok: false, message: `DO ${noWarehouse.do_number} has no SO or no sending warehouse` };

  const lines = await chunkIn<LineRow>(dos.map((d) => d.id), (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('id, delivery_order_id, so_item_id, item_code, item_group, description, qty, uom, unit_price_sen'), companyId)
      .in('delivery_order_id', batch)
      .order('line_no', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to));
  if (lines.error || lines.truncated) return { ok: false, message: 'Could not read the DO lines' };

  const members = await soNumbersOfDos(sb, companyId, dos, lines.data);
  if (!members.ok) return { ok: false, message: members.message };
  const noSo = dos.find((d) => (members.byDo.get(d.id) ?? []).length === 0);
  if (noSo) return { ok: false, message: `DO ${noSo.do_number} has no SO or no sending warehouse` };

  let refusals: Map<string, PostageRefusal>;
  try {
    refusals = await postageRefusals(sb, companyId, dos.filter((d) => d.status === 'DRAFT').map((d) => ({ ...d, soNumbers: members.byDo.get(d.id) ?? [] })), lines.data);
  } catch (e) {
    console.error('[tms-postage-do-lines] could not check the goods:', e);
    return { ok: false, message: 'Could not check whether the goods can be sent' };
  }
  const free = dos.filter((d) => d.status === 'DRAFT' && !refusals.has(d.id));
  const held = await postageLockRefusals(sb, companyId, free.map((d) => ({
    doId: d.id, warehouseId: d.warehouse_id,
    lines: lines.data.filter((l) => l.delivery_order_id === d.id).map((l) => ({ lineRef: l.id, soItemId: l.so_item_id, itemCode: l.item_code, itemGroup: l.item_group, qty: l.qty })),
  })));
  if (held.some((h) => h?.status === 503)) return { ok: false, message: 'Could not check whether the goods can be sent' };
  free.forEach((d, i) => { if (held[i]) refusals.set(d.id, { error: held[i].body.error, message: held[i].body.message }); });
  for (const d of dos) if (d.status === 'CANCELLED') refusals.set(d.id, cancelledRefusal(d.do_number));

  const linesByDo = new Map<string, PostageDoLine[]>();
  for (const l of lines.data) {
    const list = linesByDo.get(l.delivery_order_id) ?? [];
    list.push({
      lineId: l.id,
      soNumber: l.so_item_id === null ? null : members.bySoItem.get(l.so_item_id) ?? null,
      itemCode: l.item_code,
      description: l.description,
      qty: l.qty,
      uom: l.uom,
      unitPriceSen: l.unit_price_sen,
    });
    linesByDo.set(l.delivery_order_id, list);
  }
  const order = new Map(ids.map((id, i) => [id, i]));
  return {
    ok: true,
    deliveryOrders: dos
      .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
      .map((d) => ({
        doId: d.id,
        doNumber: d.do_number,
        soNumbers: members.byDo.get(d.id) ?? [],
        status: d.status,
        warehouseId: d.warehouse_id ?? '',
        lines: linesByDo.get(d.id) ?? [],
        cannotShip: refusals.get(d.id) ?? null,
      })),
  };
}
