import type { Sql } from 'postgres';
import type { getSupabaseService } from '../../db/supabase';
import { isServiceLine } from '../shared';
import { lineDiscountShare } from '../shared/line-discount-share';
import { scopeToCompanyId, type CompanyScopeCtx } from './companyScope';
import { deliverableDocNos } from './deliverable-docs-sql';
import { deliverableSoLines, type PickerLine } from './deliverable-so-lines';
import { isSmallGoods } from './delivery-invoice-flow';
import { chunkIn } from './paginate-all';
import { applySoScope } from './salesScope';
import { SO_CONVERT_HEADER } from './so-to-do-fields';
import { addressHeadOf, soAddressOf } from './tms-postage-address';
import { blockedSos } from './tms-postage-check';
import { leftToDeliver, takenByDos } from './tms-postage-taken';
import { readCompanyWarehouses } from './tms-warehouses';

type Sb = ReturnType<typeof getSupabaseService>;
type SoHead = Record<string, unknown>;

/** Goods of one SO line that can go by post: all of what is left of it. */
export type ReadyLine = {
  soItemId: string;
  itemCode: string;
  description: string | null;
  qty: number;
  valueSen: number;
  warehouseId: string | null;
  warehouseName: string | null;
};

/** An SO whose goods can all go by post now. `problem`: what to correct on the SO before a postage DO can be made. */
export type ReadySo = {
  soNumber: string;
  customerName: string | null;
  phone: string | null;
  state: string | null;
  postcode: string | null;
  problem: string | null;
  lines: ReadyLine[];
};

/** PURE. The SOs with nothing left to deliver but accessories, all READY; a service line is not goods. */
export function accessoryOnlySos(lines: readonly PickerLine[]): Map<string, PickerLine[]> {
  const bySo = new Map<string, PickerLine[]>();
  for (const l of lines) if (l.remaining > 0 && !isServiceLine(l)) bySo.set(l.docNo, [...(bySo.get(l.docNo) ?? []), l]);
  return new Map([...bySo].filter(([, own]) => own.every((l) => isSmallGoods(l) && l.notReady === null)));
}

/** What `qty` of an order line is worth, with its share of the line discount. */
export const valueOf = (l: PickerLine, qty: number): number =>
  Math.max(0, qty * l.unitPriceSen - lineDiscountShare(l.discountSen, l.qty, l.qty - l.remaining, qty));

function problemOf(soNumber: string, head: SoHead, lines: readonly ReadyLine[]): string | null {
  const address = addressHeadOf({ warehouseId: '', addressSoNumber: null, lines: [] }, 0, [soNumber], new Map([[soNumber, head]]));
  if (!address.ok) return address.body.message;
  const nowhere = lines.find((l) => l.warehouseId === null);
  return nowhere ? `${nowhere.itemCode} on ${soNumber} has no warehouse. Pick one on the SO first.` : null;
}

export type ReadySosResult = { ok: true; salesOrders: ReadySo[] } | { ok: false; what: string };

/**
 * The SOs staff can send by courier now, newest number first: every undelivered good is an accessory with stock set
 * aside, and none is taken by a DRAFT DO. The TMS checks the same rules again when it makes the drafts.
 * `salespeople` is the caller's sales scope, null for everyone's orders: their own SOs, SOs shared with them, and open ones.
 */
export async function postageReadySos(sb: Sb, c: CompanyScopeCtx, sql: () => Sql, companyId: number, salespeople: string[] | null): Promise<ReadySosResult> {
  const open = await deliverableDocNos(c, sb, sql);
  if ('error' in open) return { ok: false, what: 'the SOs' };
  if (open.docNos.length === 0) return { ok: true, salesOrders: [] };
  const candidates = accessoryOnlySos(await deliverableSoLines(sb, c, sql, open.docNos));
  const docNos = [...candidates.keys()];
  const itemIds = [...candidates.values()].flat().map((l) => l.soItemId);
  if (docNos.length === 0) return { ok: true, salesOrders: [] };

  const [blocked, taken, heads, places, warehouses] = await Promise.all([
    blockedSos(sb, companyId, docNos),
    takenByDos(sb, companyId, itemIds, []),
    chunkIn<SoHead>(docNos, (batch, from, to) =>
      applySoScope(scopeToCompanyId(sb.from('mfg_sales_orders').select<string, SoHead>(SO_CONVERT_HEADER), companyId), salespeople).in('doc_no', batch).order('doc_no').range(from, to)),
    chunkIn<{ id: string; warehouse_id: string | null }>(itemIds, (batch, from, to) =>
      scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, warehouse_id'), companyId).in('id', batch).order('id').range(from, to)),
    readCompanyWarehouses(sb, companyId),
  ]);
  if (!taken) return { ok: false, what: 'the DOs of these SOs' };
  if (heads.error || heads.truncated) return { ok: false, what: 'the SOs' };
  if (places.error || places.truncated) return { ok: false, what: 'the SO lines' };
  if (!warehouses.ok) return { ok: false, what: 'the warehouses' };
  const warehouseOf = new Map(places.data.map((r) => [r.id, r.warehouse_id]));
  const nameOf = new Map(warehouses.warehouses.map((w) => [w.id, w.name]));

  const salesOrders = heads.data
    .filter((h) => !blocked.has(String(h.doc_no)))
    .map((head): ReadySo => {
      const soNumber = String(head.doc_no);
      const lines = candidates.get(soNumber)!.flatMap((l): ReadyLine[] => {
        const qty = leftToDeliver(l.soItemId, l.remaining, taken, taken).left;
        const warehouseId = warehouseOf.get(l.soItemId) ?? null;
        return qty === 0 ? [] : [{
          soItemId: l.soItemId, itemCode: l.itemCode, description: l.description, qty, valueSen: valueOf(l, qty),
          warehouseId, warehouseName: warehouseId === null ? null : nameOf.get(warehouseId) ?? null,
        }];
      });
      const { customerName, phone, state, postcode } = soAddressOf(head);
      return { soNumber, customerName, phone, state, postcode, problem: problemOf(soNumber, head, lines), lines };
    })
    .filter((so) => so.lines.length > 0)
    .sort((a, b) => b.soNumber.localeCompare(a.soNumber));
  return { ok: true, salesOrders };
}
