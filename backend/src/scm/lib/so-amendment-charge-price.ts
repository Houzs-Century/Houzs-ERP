/* ----------------------------------------------------------------------------
   so-amendment-charge-price — a charge (storage, dispose, transport) whose
   price is cut after the Delivery Order, because the customer will not pay the
   full amount, goes through an SO Amendment and, once approved, the order line
   AND every live DO line carrying it take the new price (owner 2026-12-10, staff
   answer "1"; HC-SO-011733 STORAGE on HC-DO-2612-117 and HC-DO-2612-122).

   Only a price / discount change on a SERVICE line qualifies: code, qty,
   colour and remark stay as they are. A DO with a live Sales Invoice or
   Delivery Return is never written, and an order invoiced without a DO is
   refused, as Edit after DO refuses them. Submit asks first so the requester
   hears it; the approval asks again inside its transaction and copies the price.
   -------------------------------------------------------------------------- */

import { scopeToCompanyId } from './companyScope';
import { amendmentLinePriceOnly, type NoopCheckLine, type StoredLine } from './amendment-noop-lines';
import { catalogSaysService, copyLinePriceToDos, readAfterDoTargets, readDoLinesOfSoLine, type DoLineOfSoLine } from './so-after-do';
import type { AuditActor } from './entity-audit';
import { isServiceLine } from '../shared/service-sku';
import { AFTER_DO_INVOICED, afterDoTargetLockedRefusal, type AfterDoRefusal, type AfterDoTarget } from '../shared/so-after-do-edit';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the SCM libs */
type Db = any;

export type ChargePriceLine = { soItemId: string; doLines: DoLineOfSoLine[] };

export type ChargePricePlan =
  | { ok: true; ids: ReadonlySet<string>; lines: ChargePriceLine[]; targets: AfterDoTarget[] }
  | { ok: false; body: AfterDoRefusal };

const readFailed = (what: string): AfterDoRefusal => ({
  error: 'downstream_check_failed',
  message: `Could not read ${what}, so nothing was changed. Try again.`,
});

/** A stored so_amendment_lines row in the submit payload's shape. */
export const chargePriceRequestLine = (r: {
  sales_order_item_id: string | null; change_type: string; new_item_code: string | null; new_variants: unknown;
  new_qty: number | null; new_unit_price_sen: number | null; new_remark: string | null; new_discount_sen: number | null;
}): NoopCheckLine => ({
  salesOrderItemId: r.sales_order_item_id, changeType: r.change_type, newItemCode: r.new_item_code, newVariants: r.new_variants,
  newQty: r.new_qty, newUnitPriceSen: r.new_unit_price_sen, newRemark: r.new_remark, newDiscountSen: r.new_discount_sen,
});

const NONE: ChargePricePlan = { ok: true, ids: new Set(), lines: [], targets: [] };

/** Which of a request's lines on FROZEN order lines are charge price changes,
 *  and the DO lines each one's new price goes to. A frozen line that is not one
 *  is left to the caller's freeze refusal. */
export async function planChargePriceAmendment(
  sb: Db,
  docNo: string,
  companyId: number,
  requested: ReadonlyArray<NoopCheckLine>,
  frozenIds: ReadonlySet<string>,
): Promise<ChargePricePlan> {
  const onFrozen = requested.filter((l) => typeof l.salesOrderItemId === 'string' && frozenIds.has(l.salesOrderItemId)
    && String(l.changeType ?? '').toUpperCase() !== 'ADD');
  if (onFrozen.length === 0) return NONE;
  const { data, error } = await scopeToCompanyId(
    sb.from('mfg_sales_order_items').select('id, item_code, item_group, qty, unit_price_sen, variants, remark, discount_sen')
      .eq('doc_no', docNo).in('id', onFrozen.map((l) => String(l.salesOrderItemId))),
    companyId,
  );
  if (error) return { ok: false, body: readFailed("this order's lines") };
  const stored = new Map(((data ?? []) as Array<StoredLine & { item_group: string | null }>).map((r) => [r.id, r]));

  const ids = new Set<string>();
  for (const l of onFrozen) {
    const cur = stored.get(String(l.salesOrderItemId));
    if (!cur || !amendmentLinePriceOnly(l, cur)) continue;
    let service = isServiceLine({ itemGroup: cur.item_group, itemCode: cur.item_code });
    if (!service && cur.item_code) {
      const said = await catalogSaysService(sb, cur.item_code, companyId);
      if (said === null) return { ok: false, body: readFailed('the product') };
      service = said;
    }
    if (service) ids.add(cur.id);
  }
  if (ids.size === 0) return NONE;

  const read = await readAfterDoTargets(sb, docNo, companyId);
  if (!read.ok) return { ok: false, body: readFailed("this order's Delivery Orders") };
  if (read.invoicedWithoutDo) return { ok: false, body: AFTER_DO_INVOICED };
  const lines: ChargePriceLine[] = [];
  const carrying = new Set<string>();
  for (const id of ids) {
    const doLines = await readDoLinesOfSoLine(sb, id, companyId, read.targets);
    if (doLines === null) return { ok: false, body: readFailed("this order's Delivery Order lines") };
    for (const d of doLines) carrying.add(d.delivery_order_id);
    lines.push({ soItemId: id, doLines });
  }
  const locked = read.targets.filter((t) => t.locked && carrying.has(t.id)).map((t) => t.do_number ?? t.id);
  if (locked.length > 0) return { ok: false, body: afterDoTargetLockedRefusal(locked) };
  return { ok: true, ids, lines, targets: read.targets };
}

/** After the approval wrote the order lines: give every DO line carrying them
 *  the order line's new price. Throws on a failed write so the approval's
 *  transaction rolls back instead of leaving the DO on the old price. */
export async function copyChargePricesToDos(
  sb: Db,
  who: { companyId: number; actor: AuditActor | null; soDocNo: string },
  plan: Extract<ChargePricePlan, { ok: true }>,
): Promise<void> {
  for (const line of plan.lines) {
    if (line.doLines.length === 0) continue;
    const { data, error } = await scopeToCompanyId(
      sb.from('mfg_sales_order_items').select('item_code, qty, unit_price_sen, discount_sen').eq('id', line.soItemId), who.companyId,
    ).maybeSingle();
    if (error || !data) throw new Error(`Could not read the changed charge on ${who.soDocNo}: ${error?.message ?? 'line not found'}`);
    const so = data as { item_code: string | null; qty: number | null; unit_price_sen: number | null; discount_sen: number | null };
    const failed = await copyLinePriceToDos(sb, who, {
      item_code: so.item_code, qty: Number(so.qty ?? 0), unit_price_sen: Number(so.unit_price_sen ?? 0), discount_sen: Number(so.discount_sen ?? 0),
    }, line.doLines, plan.targets);
    if (failed.length > 0) throw new Error(`Could not update ${so.item_code ?? 'the charge'} on Delivery Order ${failed.join(', ')}.`);
  }
}

/** The order lines more than one live DO line carries: the only charges whose
 *  price cut after the DO goes through an SO Amendment. A charge on one DO line
 *  is still saved directly by Edit after DO (owner 2026-12-14). Null when the
 *  read fails. */
export async function readSplitChargeLineIds(
  sb: Db,
  companyId: number,
  targets: ReadonlyArray<AfterDoTarget>,
): Promise<string[] | null> {
  if (targets.length === 0) return [];
  const { data, error } = await scopeToCompanyId(
    sb.from('delivery_order_items').select('so_item_id').in('delivery_order_id', targets.map((t) => t.id)), companyId,
  );
  if (error) return null;
  const count = new Map<string, number>();
  for (const r of (data ?? []) as Array<{ so_item_id: string | null }>) {
    if (r.so_item_id) count.set(r.so_item_id, (count.get(r.so_item_id) ?? 0) + 1);
  }
  return [...count].filter(([, n]) => n > 1).map(([id]) => id);
}
