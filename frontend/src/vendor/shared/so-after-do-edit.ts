/* so-after-do-edit.ts — what a Sales Order still lets Logistics change once a
 * Delivery Order carries it, in ONE place the server and both screens read.
 *
 * DEV-32 (Syu, 2026-10-01): "Users with permission (ie Logistics) to edit the SO
 * even after pick DO, then the changes also update into the DO" — for charge
 * lines (transport, storage, misc) and the customer details. Her three answers:
 * charge lines only; the line goes onto the DO by itself (the user picks the DO
 * when there is more than one); a DO with an invoice or a return stays locked.
 *
 * THE RULE. A caller holding `scm.so.edit_after_do`, after pressing Override, may
 *   1. change the customer details in SO_AFTER_DO_CUSTOMER_COLS; the saved values
 *      are copied onto every live Delivery Order of the order;
 *   2. add a SERVICE line and put it on ONE live Delivery Order;
 *   3. edit a SERVICE line a Delivery Order already carries; the DO line follows.
 * Never through a Delivery Order that has a live Sales Invoice or Delivery Return
 * (`locked` below), and never on an order invoiced without a DO.
 *
 * Everyone else keeps so-identity-lock.ts and so-line-freeze.ts exactly as they
 * were. State is NOT unlockable: it picks the warehouse the goods left from.
 *
 * BYTE-IDENTICAL COPIES: backend/src/scm/shared/so-after-do-edit.ts (the SO
 * routes) and frontend/src/vendor/shared/so-after-do-edit.ts (desktop + phone).
 * Refereed by frontend/src/vendor/shared/so-line-freeze.canonical.test.ts.
 *
 * DEV-70 (syasya, 2026-10-12, Samuel's answers 2026-10-13): a second, narrower
 * door. A caller holding `scm.so.edit_price_after_do` may change the UNIT PRICE
 * and DISCOUNT of ANY line a live Delivery Order carries (product lines too);
 * qty, product and specification stay frozen. Every DO line carrying it follows,
 * and so does every live Sales Invoice line billing those DO lines, issued or
 * not: its totals, paid status and revenue entry are re-derived (Nico,
 * 2026-10-13, option B). Not through a DO with a live Delivery Return, never on
 * an order invoiced without a DO.
 *
 * Owner 2026-11-21: the widest door, and super-admin only. A caller holding
 * `scm.so.edit_lines_after_do` may change the QUANTITY and SPECIFICATION
 * (item code / variants) of a PRODUCT line a live Delivery Order carries, and
 * add or remove product lines. The change flows onto the DO line (stock
 * re-synced through the DO's own edit-after-ship machinery) and onto every live
 * Sales Invoice line billing it (totals, paid status and revenue entry
 * re-derived), issued or not — the same in-place re-derivation DEV-70 uses, now
 * with stock. A qty/spec edit or a remove is allowed only on a line a SINGLE
 * live DO line carries in full (the whole ordered qty delivered on one DO); a
 * split or partly delivered line is refused (handle each DO, or the outstanding
 * part, first). Still never through a DO with a live Delivery Return, and never
 * on an order invoiced without a DO. */

import { addressLineTwoView, townLinesStale } from './address-two-lines';
import { isServiceLine } from './service-sku';

export const SO_EDIT_AFTER_DO_PERMISSION = 'scm.so.edit_after_do';
export const SO_EDIT_PRICE_AFTER_DO_PERMISSION = 'scm.so.edit_price_after_do';
export const SO_EDIT_LINES_AFTER_DO_PERMISSION = 'scm.so.edit_lines_after_do';

/** SO header column -> the Delivery Order column it is copied into (null = the
 *  DO has no such column; the SO change still saves). address3/4 fold into the
 *  DO's address2 the way the DO create does. */
export const SO_AFTER_DO_CUSTOMER_COLS: Readonly<Record<string, string | null>> = {
  debtor_name: 'debtor_name',
  customer_id: null,
  phone: 'phone',
  email: 'email',
  address1: 'address1',
  address2: 'address2',
  address3: 'address2',
  address4: 'address2',
  city: 'city',
  postcode: 'postcode',
  ship_to_address: null,
  bill_to_address: null,
  install_to_address: null,
  customer_type: 'customer_type',
  building_type: 'building_type',
  emergency_contact_name: 'emergency_contact_name',
  emergency_contact_phone: 'emergency_contact_phone',
  emergency_contact_relationship: 'emergency_contact_relationship',
};

/** A live Delivery Order of the order, as the detail payload carries it.
 *  `locked` = it has a live Sales Invoice or Delivery Return; `returned` = a
 *  live Delivery Return alone (the one that also stops a price change). */
export type AfterDoTarget = { id: string; do_number: string | null; status: string | null; locked: boolean; returned?: boolean };

export type AfterDoRefusal = { error: string; message: string; [k: string]: unknown };

export const AFTER_DO_FORBIDDEN: AfterDoRefusal = {
  error: 'forbidden_edit_after_do',
  message: 'Changing a Sales Order after its Delivery Order needs the "Edit SO after DO" permission.',
};

export const AFTER_DO_PRICE_FORBIDDEN: AfterDoRefusal = {
  error: 'forbidden_edit_price_after_do',
  message: 'Changing a line price after its Delivery Order needs the "Edit SO line price after DO" permission.',
};

export function afterDoPriceReturnedRefusal(doNumbers: ReadonlyArray<string>): AfterDoRefusal {
  return {
    error: 'after_do_price_returned',
    message: `${doNumbers.join(', ')} has a Delivery Return. Cancel the return first to change this price.`,
    doNumbers: [...doNumbers],
  };
}

export const AFTER_DO_PRICE_NOT_DELIVERED: AfterDoRefusal = {
  error: 'after_do_price_not_on_do',
  message: 'No open Delivery Order carries this line. Change its price with Edit instead.',
};

export const AFTER_DO_LINES_FORBIDDEN: AfterDoRefusal = {
  error: 'forbidden_edit_lines_after_do',
  message: 'Changing a line\'s quantity or specification, or adding/removing a line, after its Delivery Order needs the "Edit SO line items after DO" permission (super admin).',
};

/** A qty/spec edit (or a remove) after the DO is allowed only on a product line
 *  a SINGLE live DO line carries IN FULL — the whole ordered qty on one DO. A
 *  split line, or one still partly undelivered, is refused: the right place is
 *  each Delivery Order, or the outstanding part first. */
export const AFTER_DO_LINE_NOT_SETTLED: AfterDoRefusal = {
  error: 'after_do_line_not_settled',
  message: 'This line is split across Delivery Orders or not fully delivered, so its quantity and specification cannot be changed here. Change each Delivery Order directly, or settle the outstanding part first.',
};

export const AFTER_DO_SERVICE_ONLY: AfterDoRefusal = {
  error: 'after_do_service_only',
  message: 'After the Delivery Order, only charge lines (transport, storage, misc) can be added or changed here.',
};

export const AFTER_DO_INVOICED: AfterDoRefusal = {
  error: 'after_do_invoiced',
  message: 'This order already has a Sales Invoice. Cancel the invoice first to change it.',
};

export const AFTER_DO_NO_DO: AfterDoRefusal = {
  error: 'after_do_no_do',
  message: 'This order has no open Delivery Order to put the charge on.',
};

export function afterDoTargetLockedRefusal(doNumbers: ReadonlyArray<string>): AfterDoRefusal {
  return {
    error: 'after_do_target_locked',
    message: `${doNumbers.join(', ')} already has a Sales Invoice or Delivery Return. Cancel it first to change this order.`,
    doNumbers: [...doNumbers],
  };
}

export function afterDoFieldsRefusal(cols: ReadonlyArray<string>): AfterDoRefusal {
  return {
    error: 'so_identity_locked',
    message: `After the Delivery Order only the customer name, phone, email, address and contact can change (not: ${cols.join(', ')}).`,
    lockedFields: [...cols],
  };
}

/** The locked columns a change touches that the permission does NOT unlock. */
export function afterDoBlockedCols(changedLocked: ReadonlyArray<string>): string[] {
  return changedLocked.filter((col) => !(col in SO_AFTER_DO_CUSTOMER_COLS));
}

/** The DO's address2 for every way an SO reaches a DO: SO lines 2, 3 and 4 joined,
 *  leaving out a line 3 / 4 that only repeats the town, and both when they are an
 *  old town (`townLinesStale`). `so` needs address1-4, postcode, city and
 *  customer_state. */
export function soDoAddress2(so: Record<string, unknown>): string | null {
  const col = (key: string) => (so[key] as string | null | undefined) ?? null;
  const town = { postcode: col('postcode'), city: col('city'), state: col('customer_state') };
  const l2 = col('address2');
  const l3 = col('address3');
  const l4 = col('address4');
  const stale = townLinesStale([col('address1'), l2, l3, l4], town.postcode);
  return addressLineTwoView(l2, stale ? null : l3, stale ? null : l4, town).trim() || null;
}

const townOf = (so: Record<string, unknown>) => ({
  postcode: so.postcode as string | null | undefined, city: so.city as string | null | undefined, state: so.customer_state as string | null | undefined,
});
const linesOf = (so: Record<string, unknown>) =>
  [so.address1, so.address2, so.address3, so.address4].map((v) => (v as string | null | undefined) ?? null);
const isStale = (so: Record<string, unknown>): boolean => townLinesStale(linesOf(so), townOf(so).postcode);

/** `soDoAddress2` of an order just edited: a line 3 / 4 the edit left as it was,
 *  and that only repeated the town in `before`, is the old town now and stays out. */
export function soDoAddress2AfterEdit(so: Record<string, unknown>, before: Record<string, unknown>): string | null {
  const [, b2, b3, b4] = linesOf(before);
  const town = townOf(before);
  const [two, three, four] = [[null, null], [b3, null], [b3, b4]].map(([l3, l4]) => addressLineTwoView(b2, l3, l4, town));
  const [, , l3, l4] = linesOf(so);
  return soDoAddress2({
    ...so,
    address3: l3 === b3 && two === three ? null : l3,
    address4: l4 === b4 && three === four ? null : l4,
  });
}

/** The DO header columns (DB names) carrying the SAVED order's customer details,
 *  for the SO columns this change touched, and address2 only when `soDoAddress2`
 *  differs from `before`, the order as it was: line 1, the postcode and the city
 *  decide it too, and a line 2 typed on the DO otherwise stays (PR 6796). When lines 2
 *  to 4 are as they were, only their becoming (or no longer being) an old town
 *  counts: a corrected city must not add the old one. */
export function doHeaderPatchFromSo(so: Record<string, unknown>, changedCols: ReadonlyArray<string>, before: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const col of changedCols) {
    const target = SO_AFTER_DO_CUSTOMER_COLS[col];
    if (!target || target === 'address2') continue;
    out[target] = so[col] ?? null;
  }
  const linesMoved = linesOf(so).slice(1).some((l, i) => (l ?? '') !== (linesOf(before)[i + 1] ?? ''));
  const next = soDoAddress2AfterEdit(so, before);
  if ((linesMoved || isStale(so) !== isStale(before)) && next !== soDoAddress2(before)) out.address2 = next;
  return out;
}

const oldDoAddress2 = (so: Record<string, unknown>): string =>
  String(so.address2 ?? [so.address3, so.address4].filter(Boolean).join(', ')).trim();

/** True when an edit of SO lines 2 to 4 must refresh a DO whose line 2 is still
 *  the old copy of the SO, so a street it lost comes back. A line 2 typed on the
 *  DO differs from that copy and stays (PR 6796). */
export function doKeepsOldAddress2(doAddress2: unknown, so: Record<string, unknown>, changedCols: ReadonlyArray<string>, before: Record<string, unknown>): boolean {
  const held = String(doAddress2 ?? '').trim();
  return changedCols.some((col) => SO_AFTER_DO_CUSTOMER_COLS[col] === 'address2')
    && held === oldDoAddress2(before)
    && held !== (soDoAddress2AfterEdit(so, before) ?? '');
}

/** Whether the customer details may be copied onto these DOs: every one open. */
export function afterDoHeaderRefusal(targets: ReadonlyArray<AfterDoTarget>, invoicedWithoutDo: boolean): AfterDoRefusal | null {
  if (invoicedWithoutDo) return AFTER_DO_INVOICED;
  const locked = targets.filter((t) => t.locked).map((t) => t.do_number ?? t.id);
  return locked.length > 0 ? afterDoTargetLockedRefusal(locked) : null;
}

export type AfterDoPick = { ok: true; target: AfterDoTarget } | { ok: false; refusal: AfterDoRefusal };

/** Which DO a new charge line goes on. One open DO is picked by itself; with
 *  several, the caller must name one. */
export function pickAfterDoTarget(targets: ReadonlyArray<AfterDoTarget>, requestedId: string | null): AfterDoPick {
  if (requestedId) {
    const t = targets.find((x) => x.id === requestedId);
    if (!t) return { ok: false, refusal: AFTER_DO_NO_DO };
    return t.locked ? { ok: false, refusal: afterDoTargetLockedRefusal([t.do_number ?? t.id]) } : { ok: true, target: t };
  }
  const open = targets.filter((t) => !t.locked);
  if (open.length === 1) return { ok: true, target: open[0] };
  if (open.length > 1) {
    return {
      ok: false,
      refusal: {
        error: 'after_do_pick_do',
        message: 'This order has more than one Delivery Order. Pick the one the charge goes on.',
        dos: open.map((t) => ({ id: t.id, do_number: t.do_number })),
      },
    };
  }
  return { ok: false, refusal: targets.length > 0 ? afterDoTargetLockedRefusal(targets.map((t) => t.do_number ?? t.id)) : AFTER_DO_NO_DO };
}

/** A charge line: the only kind the permission adds or edits after the DO. */
export function afterDoLineAllowed(line: { itemCode?: string | null; itemGroup?: string | null; category?: string | null }): boolean {
  return isServiceLine({ itemCode: line.itemCode ?? null, itemGroup: line.itemGroup ?? null, category: line.category ?? null });
}

/** The part of an SO line's discount one of its DO lines carries. A DO line of
 *  a partly delivered line holds fewer units, so it takes its share; the last
 *  DO line takes the rounding remainder so the shares add up to the SO figure. */
export function doLineDiscountShares(discountSen: number, soQty: number, doQtys: ReadonlyArray<number>): number[] {
  if (doQtys.length === 0 || !(soQty > 0)) return doQtys.map(() => 0);
  const shares = doQtys.map((q) => Math.round(discountSen * q / soQty));
  if (doQtys.reduce((s, q) => s + q, 0) >= soQty) shares[shares.length - 1] = discountSen - shares.slice(0, -1).reduce((s, v) => s + v, 0);
  return shares;
}
