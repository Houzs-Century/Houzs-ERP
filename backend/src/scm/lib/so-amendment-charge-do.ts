/* ----------------------------------------------------------------------------
   so-amendment-charge-do — a charge line an approved change request ADDS to an
   order that a live Delivery Order already carries goes onto that DO, the way
   Edit after DO (DEV-32, shared/so-after-do-edit.ts) puts it there. The approval
   used to insert the order line only, so the charge never reached a DO or an
   invoice (owner 2026-12-08 「修好」; HC-SO-009970: RM 150 transport paid, DO and
   invoice without it).

   DEV-32's rule, unchanged: one open DO takes the charge by itself; with several
   a change request cannot tell which, so it is refused (Edit after DO lets the
   user pick); a DO with a live Sales Invoice or Delivery Return is never written.
   An order with no live DO yet is untouched: the charge rides on its first DO.
   The submit route asks first so the requester hears the refusal; the approval
   asks again (a DO or an invoice can appear in between) and places the line
   inside its own transaction, so an order never keeps a charge its DO lacks.
   -------------------------------------------------------------------------- */

import { scopeToCompanyId } from './companyScope';
import { addChargeLineToDo, catalogSaysService, readAfterDoTargets } from './so-after-do';
import type { AuditActor } from './entity-audit';
import { isServiceLine, isServiceSkuCode } from '../shared/service-sku';
import { AFTER_DO_INVOICED, pickAfterDoTarget, type AfterDoRefusal, type AfterDoTarget } from '../shared/so-after-do-edit';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the SCM libs */
type Db = any;

export type AmendmentChargePlan =
  | { ok: true; target: AfterDoTarget | null }
  | { ok: false; body: AfterDoRefusal };

/** Thrown when the order's own rules stop an approval; the approve route answers
 *  it with a 409 carrying `body`, never as a system error. */
export class AmendmentRefusal extends Error {
  readonly body: AfterDoRefusal;
  constructor(body: AfterDoRefusal) {
    super(body.message);
    this.name = 'AmendmentRefusal';
    this.body = body;
  }
}

const readFailed = (what: string): AfterDoRefusal => ({
  error: 'downstream_check_failed',
  message: `Could not read ${what}, so nothing was changed. Try again.`,
});

export const AMENDMENT_PRICE_AFTER_DO =
  'This line is already on a Delivery Order, so this request cannot change its price. Reject it, then use "Change price after DO" on the Sales Order.';
export const AMENDMENT_LINE_AFTER_DO =
  'This line is already on a Delivery Order or Sales Invoice, so this request cannot be applied. Reject it, or cancel that document first.';

export const AMENDMENT_CHARGE_PICK_DO: AfterDoRefusal = {
  error: 'amendment_charge_pick_do',
  message: 'This order has more than one open Delivery Order. Add the charge with Edit after DO, where you pick the Delivery Order.',
};

/** Which DO the charge lines among `addedItemCodes` go on: none (no charge
 *  added, or no live DO yet), the one open DO, or a refusal. */
export async function planAmendmentChargeAdds(
  sb: Db, docNo: string, companyId: number, addedItemCodes: ReadonlyArray<string>,
): Promise<AmendmentChargePlan> {
  let addsCharge = false;
  for (const code of new Set(addedItemCodes.map((c) => c.trim()).filter(Boolean))) {
    if (isServiceSkuCode(code)) { addsCharge = true; break; }
    const service = await catalogSaysService(sb, code, companyId);
    if (service === null) return { ok: false, body: readFailed('the product') };
    if (service) { addsCharge = true; break; }
  }
  if (!addsCharge) return { ok: true, target: null };

  const read = await readAfterDoTargets(sb, docNo, companyId);
  if (!read.ok) return { ok: false, body: readFailed("this order's Delivery Orders") };
  if (read.targets.length === 0) return { ok: true, target: null };
  if (read.invoicedWithoutDo) return { ok: false, body: AFTER_DO_INVOICED };
  const pick = pickAfterDoTarget(read.targets, null);
  if (pick.ok) return { ok: true, target: pick.target };
  if (pick.refusal.error === 'after_do_pick_do') return { ok: false, body: { ...AMENDMENT_CHARGE_PICK_DO, dos: pick.refusal.dos } };
  return { ok: false, body: pick.refusal };
}

/** After the approval inserted its lines: put each added CHARGE line onto the
 *  planned DO. Throws on a failed write so the approval's transaction rolls the
 *  whole change back instead of leaving the charge on the order alone. */
export async function placeAmendmentChargeLines(
  sb: Db,
  who: { companyId: number; actor: AuditActor | null; soDocNo: string },
  addedLineIds: ReadonlyArray<string>,
  target: AfterDoTarget,
): Promise<string[]> {
  if (addedLineIds.length === 0) return [];
  const { data, error } = await scopeToCompanyId(
    sb.from('mfg_sales_order_items').select('id, item_code, item_group').in('id', [...addedLineIds]), who.companyId,
  );
  if (error) throw new Error(`Could not read the added lines of ${who.soDocNo}: ${error.message}`);
  const charges = ((data ?? []) as Array<{ id: string; item_code: string | null; item_group: string | null }>)
    .filter((l) => isServiceLine({ itemGroup: l.item_group, itemCode: l.item_code }));
  const placed: string[] = [];
  for (const l of charges) {
    const put = await addChargeLineToDo(sb, who, l.id, target);
    if (!put.ok) throw new Error(`Could not put ${l.item_code ?? 'the charge'} on Delivery Order ${target.do_number ?? target.id}: ${put.reason}`);
    placed.push(put.doItemId);
  }
  return placed;
}
