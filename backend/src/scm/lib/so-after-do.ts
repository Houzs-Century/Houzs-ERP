
import { chunkIn } from './paginate-all';
import { scopeToCompanyId } from './companyScope';
import { buildDoItemRow } from './do-item-row';
import { recomputeDoTotals } from './do-totals';
import { coerceEmptyDates } from './date-coerce';
import { enqueueEdit } from './autocount-outbox';
import { recomputeTotals as recomputeSiTotals } from './si-from-do';
import { recomputeSiPaid } from './si-order-deposit';
import { resyncSiRevenue } from './post-si-revenue';
import { isPostageDo } from './delivery-type';
import { changesRecipient, courierGuard, courierLockRefusal, type CourierLockRefusal } from './postage-courier-lock';
import { parcelOwnColumns, type ParcelAddress } from './postage-parcel-address';
import { recordEntityAudit, compactChanges, fieldChange, type AuditActor } from './entity-audit';
import { PARCEL_ROW_COLS, sameRecipientButLine2, type SharedParcelPlan } from './so-shared-parcel';
import { ADDRESS_SO } from './tms-postage-repeat';
import { normalizePhone } from '../shared/phone';
import { isServiceCategory } from '../shared/service-sku';
import { DO_COURIER_LOCK_COLS } from '../shared/do-header-lock';
import { AFTER_DO_FORBIDDEN, AFTER_DO_NO_DO, SO_AFTER_DO_CUSTOMER_COLS, doHeaderPatchFromSo, doKeepsOldAddress2, doLineDiscountShares, soDoAddress2, isSoAddressCol, type AfterDoTarget } from '../shared/so-after-do-edit';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the SCM libs */
type Db = any;

const live = (s: string | null | undefined): boolean => String(s ?? '').trim().toUpperCase() !== 'CANCELLED';

export type AfterDoRead =
  | { ok: true; targets: AfterDoTarget[]; invoicedWithoutDo: boolean }
  | { ok: false; reason: string };

/** The live Delivery Orders carrying this order (by header or by line), each
 *  marked `locked` when a live Sales Invoice or Delivery Return hangs off it —
 *  the same test as the DO routes' doHasDownstream. A failed read is a refusal,
 *  never an empty list: an empty list is what lets the write through. */
export async function readAfterDoTargets(sb: Db, docNo: string, companyId: number): Promise<AfterDoRead> {
  const [linesRes, ownDosRes, sisRes] = await Promise.all([
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id').eq('doc_no', docNo), companyId),
    scopeToCompanyId(sb.from('delivery_orders').select('id').eq('so_doc_no', docNo), companyId),
    scopeToCompanyId(sb.from('sales_invoices').select('id, status, delivery_order_id').eq('so_doc_no', docNo), companyId),
  ]);
  if (linesRes.error) return { ok: false, reason: `mfg_sales_order_items: ${linesRes.error.message}` };
  if (ownDosRes.error) return { ok: false, reason: `delivery_orders: ${ownDosRes.error.message}` };
  if (sisRes.error) return { ok: false, reason: `sales_invoices: ${sisRes.error.message}` };
  const lineIds = ((linesRes.data ?? []) as Array<{ id: string }>).map((l) => l.id);
  const invoicedWithoutDo = ((sisRes.data ?? []) as Array<{ status: string | null; delivery_order_id: string | null }>)
    .some((s) => live(s.status) && !s.delivery_order_id);

  const byLine = await chunkIn<{ delivery_order_id: string }>(lineIds, (batch, from, to) =>
    sb.from('delivery_order_items').select('delivery_order_id').in('so_item_id', batch).range(from, to));
  if (byLine.error) return { ok: false, reason: `delivery_order_items: ${byLine.error.message}` };
  const ids = [...new Set([
    ...((ownDosRes.data ?? []) as Array<{ id: string }>).map((d) => d.id),
    ...byLine.data.map((l) => l.delivery_order_id),
  ].filter(Boolean))];
  if (ids.length === 0) return { ok: true, targets: [], invoicedWithoutDo };

  type Child = { delivery_order_id: string | null; status: string | null };
  const [heads, sis, drs] = await Promise.all([
    chunkIn<{ id: string; do_number: string | null; status: string | null }>(ids, (batch, from, to) =>
      scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, status').in('id', batch), companyId).range(from, to)),
    chunkIn<Child>(ids, (batch, from, to) =>
      sb.from('sales_invoices').select('delivery_order_id, status').in('delivery_order_id', batch).range(from, to)),
    chunkIn<Child>(ids, (batch, from, to) =>
      sb.from('delivery_returns').select('delivery_order_id, status').in('delivery_order_id', batch).range(from, to)),
  ]);
  if (heads.error) return { ok: false, reason: `delivery_orders: ${heads.error.message}` };
  if (sis.error) return { ok: false, reason: `sales_invoices: ${sis.error.message}` };
  if (drs.error) return { ok: false, reason: `delivery_returns: ${drs.error.message}` };
  const locked = new Set([...sis.data, ...drs.data].filter((r) => live(r.status)).map((r) => r.delivery_order_id));
  const returned = new Set(drs.data.filter((r) => live(r.status)).map((r) => r.delivery_order_id));
  const targets = heads.data
    .filter((h) => live(h.status))
    .sort((a, b) => String(a.do_number ?? '').localeCompare(String(b.do_number ?? '')))
    .map((h) => ({ id: h.id, do_number: h.do_number ?? null, status: h.status ?? null, locked: locked.has(h.id), returned: returned.has(h.id) }));
  return { ok: true, targets, invoicedWithoutDo };
}

export type AfterDoOpen =
  | { ok: true; targets: AfterDoTarget[]; invoicedWithoutDo: boolean }
  | { ok: false; status: 403 | 409; body: Record<string, unknown> };

/** The gate every after-DO write passes first: the permission, then a readable
 *  list of the order's live DOs, of which there must be at least one. */
export async function openAfterDo(sb: Db, docNo: string, permitted: boolean, companyId: number): Promise<AfterDoOpen> {
  if (!permitted) return { ok: false, status: 403, body: AFTER_DO_FORBIDDEN };
  const read = await readAfterDoTargets(sb, docNo, companyId);
  if (!read.ok) {
    return { ok: false, status: 409, body: { error: 'downstream_check_failed', message: `Could not read this order's Delivery Orders, so nothing was changed. Try again (${read.reason}).` } };
  }
  if (read.targets.length === 0) return { ok: false, status: 409, body: AFTER_DO_NO_DO };
  return { ok: true, targets: read.targets, invoicedWithoutDo: read.invoicedWithoutDo };
}

/** The catalog's word on whether a code is a charge (SERVICE) SKU. The client's
 *  item_group is not trusted for this: it decides what the permission unlocks. */
export async function catalogSaysService(sb: Db, itemCode: string, companyId: number): Promise<boolean | null> {
  const { data, error } = await scopeToCompanyId(
    sb.from('mfg_products').select('category').eq('code', itemCode), companyId,
  ).maybeSingle();
  if (error) return null;
  return isServiceCategory((data as { category?: string | null } | null)?.category ?? null);
}

type Who = { companyId: number; actor: AuditActor | null; soDocNo: string };

const queueDoEdit = (sb: Db, who: Who, doId: string, newLineIds: string[] = []) =>
  enqueueEdit(sb, { companyId: who.companyId, docType: 'DO', docId: doId, newLineIds, createdBy: who.actor?.id ?? null });

/** Why the courier's order of one of these DOs stops the save, null when these columns do not reach a parcel or no DO has one. */
export async function recipientLockRefusal(sb: Db, companyId: number, changedCols: ReadonlyArray<string>, targets: ReadonlyArray<AfterDoTarget>): Promise<CourierLockRefusal | null> {
  const reaches = changedCols.some((col) => DO_COURIER_LOCK_COLS.has(SO_AFTER_DO_CUSTOMER_COLS[col] ?? ''));
  return reaches ? courierLockRefusal(sb, companyId, targets.map((t) => t.id), 'edit') : null;
}

/** Copy the SAVED order's customer details onto each target DO. Returns the DO
 *  numbers whose write failed, so the route can say so instead of claiming both
 *  documents agree. `oldTownCleared` names the SO lines this save blanked itself
 *  (`clearOldTownLines`): that alone never replaces a line 2 typed on the DO, only
 *  one that is still a copy of the order. An order with its own parcel address
 *  (`postage_address`, owner 2026-12-28) sends no address to its postage DOs:
 *  those keep the parcel's. `shared`: the postage DOs that also carry another SO's
 *  goods, with the whole recipient to write or none (`planSharedParcels`). Any other DO
 *  that names another SO follows only while it has this SO's recipient, and counts as
 *  failed otherwise: single columns would mix two addresses (PR 7161). */
export async function copyCustomerDetailsToDos(
  sb: Db,
  who: Who,
  soRow: Record<string, unknown>,
  changedCols: ReadonlyArray<string>,
  soBefore: Record<string, unknown>,
  targets: ReadonlyArray<AfterDoTarget>,
  addressConfirmed: boolean,
  oldTownCleared: ReadonlyArray<string>,
  shared: ReadonlyMap<string, SharedParcelPlan>,
): Promise<string[]> {
  const soWithoutOldTown = { ...soBefore, ...Object.fromEntries(oldTownCleared.map((col) => [col, null])) };
  const patch = doHeaderPatchFromSo(soRow, changedCols, soWithoutOldTown, addressConfirmed);
  for (const col of ['phone', 'emergency_contact_phone']) {
    if (typeof patch[col] === 'string') patch[col] = normalizePhone(patch[col] as string) ?? patch[col];
  }
  coerceEmptyDates(patch);
  const addressEdited = changedCols.some(isSoAddressCol);
  if (Object.keys(patch).length === 0 && !addressEdited) return [];
  const readCols = [...new Set([...Object.keys(patch), 'address2', 'delivery_type', 'so_doc_no', 'debtor_name', 'phone', 'address1', 'postcode', ...(shared.size > 0 ? PARCEL_ROW_COLS : [])])];
  const failed: string[] = [];
  const parcelOwn = parcelOwnColumns((soRow.postage_address as ParcelAddress | null | undefined) ?? null);
  for (const t of targets) {
    const { data: before, error: beforeErr } = await scopeToCompanyId(
      sb.from('delivery_orders').select(readCols.join(', ')).eq('id', t.id), who.companyId,
    ).maybeSingle();
    if (beforeErr) { failed.push(t.do_number ?? t.id); continue; }
    const prev = (before ?? {}) as Record<string, unknown>;
    const stillCopy = oldTownCleared.length > 0 && (prev.address2 ?? null) === soDoAddress2(soBefore);
    const copied: Record<string, unknown> = stillCopy || doKeepsOldAddress2(prev.address2, soRow, changedCols, soBefore)
      ? { ...patch, address2: soDoAddress2(soRow) } : patch;
    const ownAddress = parcelOwn.size > 0 && isPostageDo(prev as { delivery_type?: string | null });
    const without = (skip: (col: string) => boolean) => Object.fromEntries(Object.entries(copied).filter(([col]) => !skip(col)));
    const plan = shared.get(t.id);
    const write = plan ? { ...without((col) => PARCEL_ROW_COLS.includes(col)), ...plan.row } : ownAddress ? without((col) => parcelOwn.has(col)) : copied;
    const cols = Object.keys(write);
    if (cols.length === 0 && !plan?.note) continue;
    if (!plan && prev.so_doc_no && prev.so_doc_no !== who.soDocNo && !sameRecipientButLine2(prev, soBefore)) { failed.push(t.do_number ?? t.id); continue; }
    const courier = changesRecipient(write, prev) ? await courierGuard(sb, who.companyId, t.id, 'edit') : null;
    if (courier?.refusal) { failed.push(t.do_number ?? t.id); continue; }
    const update = scopeToCompanyId(
      sb.from('delivery_orders').update({ ...write, updated_at: new Date().toISOString() }).eq('id', t.id), who.companyId,
    );
    const { data: written, error } = await (courier ? courier.whileUnlocked(update as any) as typeof update : update).select('id');
    if (error || (written ?? []).length === 0) { failed.push(t.do_number ?? t.id); continue; }
    await recordEntityAudit(sb, {
      entityType: 'DELIVERY_ORDER', entityId: t.id, entityDocNo: t.do_number, action: 'UPDATE',
      actor: who.actor, companyId: who.companyId, statusSnapshot: t.status,
      note: plan?.note ?? `Customer details copied from ${who.soDocNo} (edit after DO)`,
      fieldChanges: compactChanges([
        ...cols.map((col) => fieldChange(col, prev[col] ?? null, write[col] ?? null)),
        ...(plan?.note && plan.row ? [fieldChange(ADDRESS_SO, null, who.soDocNo)] : []),
      ]),
    });
    await queueDoEdit(sb, who, t.id);
  }
  return failed;
}

const SO_LINE_COLS = 'id, item_code, item_group, description, description2, uom, qty, unit_price_sen, discount_sen, unit_cost_sen, variants, remark, line_delivery_date';

/** Put a just-added SO charge line onto the target DO. */
export async function addChargeLineToDo(
  sb: Db,
  who: Who,
  soItemId: string,
  target: AfterDoTarget,
): Promise<{ ok: true; doItemId: string } | { ok: false; reason: string }> {
  const { data: so, error: soErr } = await scopeToCompanyId(
    sb.from('mfg_sales_order_items').select(SO_LINE_COLS).eq('id', soItemId), who.companyId,
  ).maybeSingle();
  if (soErr || !so) return { ok: false, reason: soErr?.message ?? 'sales order line not found' };
  const l = so as Record<string, unknown>;
  const { data: maxNoRow, error: maxNoErr } = await sb.from('delivery_order_items').select('line_no')
    .eq('delivery_order_id', target.id).order('line_no', { ascending: false, nullsFirst: false }).limit(1).maybeSingle();
  if (maxNoErr) return { ok: false, reason: `delivery_order_items: ${maxNoErr.message}` };
  const maxNo = (maxNoRow as { line_no?: number | null } | null)?.line_no;
  const row = buildDoItemRow(target.id, {
    itemCode: l.item_code, itemGroup: l.item_group, description: l.description, description2: l.description2,
    uom: l.uom, qty: l.qty, unitPriceSen: l.unit_price_sen, discountSen: l.discount_sen, unitCostSen: l.unit_cost_sen,
    variants: l.variants, notes: l.remark, lineDeliveryDate: l.line_delivery_date, soItemId,
  }, typeof maxNo === 'number' ? maxNo + 1 : null, null, new Map());
  const { data: ins, error } = await sb.from('delivery_order_items')
    .insert({ ...row, company_id: who.companyId }).select('id').single();
  if (error || !ins) return { ok: false, reason: error?.message ?? 'insert failed' };
  const doItemId = String((ins as { id: string }).id);
  await recomputeDoTotals(sb, target.id);
  await recordEntityAudit(sb, {
    entityType: 'DELIVERY_ORDER', entityId: target.id, entityDocNo: target.do_number, action: 'UPDATE',
    actor: who.actor, companyId: who.companyId, statusSnapshot: target.status,
    note: `Line added from ${who.soDocNo} (edit after DO): ${String(l.item_code ?? '')}`,
    fieldChanges: compactChanges([
      fieldChange('itemCode', null, row.item_code ?? null),
      fieldChange('qty', null, row.qty),
      fieldChange('unitPriceSen', null, row.unit_price_sen),
      fieldChange('lineTotalSen', null, row.line_total_sen),
    ]),
  });
  await queueDoEdit(sb, who, target.id, [doItemId]);
  return { ok: true, doItemId };
}

export type DoLineOfSoLine = { id: string; delivery_order_id: string; qty: number };

/** The DO lines that carry one SO line, on live DOs only. */
export async function readDoLinesOfSoLine(sb: Db, soItemId: string, companyId: number, targets: ReadonlyArray<AfterDoTarget>): Promise<DoLineOfSoLine[] | null> {
  const { data, error } = await scopeToCompanyId(
    sb.from('delivery_order_items').select('id, delivery_order_id, qty').eq('so_item_id', soItemId), companyId,
  );
  if (error) return null;
  const liveIds = new Set(targets.map((t) => t.id));
  return ((data ?? []) as DoLineOfSoLine[]).filter((r) => liveIds.has(r.delivery_order_id));
}

/** DEV-70 — after an SO line's price saved, give every DO line carrying it the
 *  same unit price and its share of the discount. Each DO line keeps its own
 *  qty: a partly delivered line's DO carries fewer units than the order.
 *  Returns the DO numbers whose write failed. */
export async function copyLinePriceToDos(
  sb: Db,
  who: Who,
  soLine: { item_code: string | null; qty: number; unit_price_sen: number; discount_sen: number },
  doLines: ReadonlyArray<DoLineOfSoLine>,
  targets: ReadonlyArray<AfterDoTarget>,
): Promise<string[]> {
  const shares = doLineDiscountShares(soLine.discount_sen, soLine.qty, doLines.map((d) => Number(d.qty)));
  const failed: string[] = [];
  for (const [i, d] of doLines.entries()) {
    const target = targets.find((t) => t.id === d.delivery_order_id);
    const label = target?.do_number ?? d.delivery_order_id;
    const { data: prev, error: prevErr } = await scopeToCompanyId(
      sb.from('delivery_order_items').select('qty, unit_price_sen, discount_sen, line_cost_sen').eq('id', d.id), who.companyId,
    ).maybeSingle();
    if (prevErr || !prev) { failed.push(label); continue; }
    const p = prev as { qty: number | null; unit_price_sen: number | null; discount_sen: number | null; line_cost_sen: number | null };
    const qty = Number(p.qty ?? 0), unit = soLine.unit_price_sen, disc = shares[i];
    const lineTotal = Math.max(0, qty * unit - disc);
    const { error } = await scopeToCompanyId(
      sb.from('delivery_order_items').update({
        unit_price_sen: unit, discount_sen: disc, line_total_sen: lineTotal,
        line_margin_sen: lineTotal - Number(p.line_cost_sen ?? 0),
      }).eq('id', d.id), who.companyId,
    );
    if (error) { failed.push(label); continue; }
    await recomputeDoTotals(sb, d.delivery_order_id);
    await recordEntityAudit(sb, {
      entityType: 'DELIVERY_ORDER', entityId: d.delivery_order_id, entityDocNo: target?.do_number ?? null, action: 'UPDATE',
      actor: who.actor, companyId: who.companyId, statusSnapshot: target?.status ?? null,
      note: `Line price updated from ${who.soDocNo} (price after DO): ${String(soLine.item_code ?? '')}`,
      fieldChanges: compactChanges([
        fieldChange('unitPriceSen', p.unit_price_sen ?? null, unit),
        fieldChange('discountSen', p.discount_sen ?? null, disc),
      ]),
    });
    await queueDoEdit(sb, who, d.delivery_order_id);
  }
  return failed;
}

/** DEV-70 option B (Nico 2026-10-13) — after the DO lines took the new price,
 *  every live Sales Invoice line billing them takes it too, issued or not. Each
 *  invoice is then re-totalled, its paid status re-derived and its revenue
 *  entry voided and re-posted at the new total (resyncSiRevenue, the owner's
 *  2026-06-01 ruling for a line edited after issue), then queued to AutoCount.
 *  Returns the invoice numbers whose write failed. */
export async function copyLinePriceToInvoices(
  sb: Db,
  who: Who,
  soLine: { item_code: string | null; qty: number; unit_price_sen: number; discount_sen: number },
  doLineIds: ReadonlyArray<string>,
): Promise<string[]> {
  if (doLineIds.length === 0) return [];
  const { data: lines, error } = await scopeToCompanyId(
    sb.from('sales_invoice_items').select('id, sales_invoice_id, qty, unit_price_sen, discount_sen, tax_sen, line_cost_sen').in('do_item_id', doLineIds), who.companyId,
  );
  if (error) return ['(invoice lines unreadable)'];
  type SiLine = { id: string; sales_invoice_id: string; qty: number | null; unit_price_sen: number | null; discount_sen: number | null; tax_sen: number | null; line_cost_sen: number | null };
  const all = (lines ?? []) as SiLine[];
  if (all.length === 0) return [];
  const { data: heads, error: headErr } = await scopeToCompanyId(
    sb.from('sales_invoices').select('id, invoice_number, status').in('id', [...new Set(all.map((l) => l.sales_invoice_id))]), who.companyId,
  );
  if (headErr) return ['(invoices unreadable)'];
  const liveHeads = ((heads ?? []) as Array<{ id: string; invoice_number: string | null; status: string | null }>).filter((h) => live(h.status));
  const billed = all.filter((l) => liveHeads.some((h) => h.id === l.sales_invoice_id));
  const shares = doLineDiscountShares(soLine.discount_sen, soLine.qty, billed.map((l) => Number(l.qty ?? 0)));
  const failed: string[] = [];
  for (const h of liveHeads) {
    const label = h.invoice_number ?? h.id;
    const changes: Array<ReturnType<typeof fieldChange>> = [];
    let ok = true;
    for (const [i, l] of billed.entries()) {
      if (l.sales_invoice_id !== h.id) continue;
      const qty = Number(l.qty ?? 0), unit = soLine.unit_price_sen, disc = shares[i];
      const lineTotal = Math.max(0, qty * unit - disc + Number(l.tax_sen ?? 0));
      const { error: upErr } = await scopeToCompanyId(
        sb.from('sales_invoice_items').update({
          unit_price_sen: unit, discount_sen: disc, line_total_sen: lineTotal,
          line_margin_sen: lineTotal - Number(l.line_cost_sen ?? 0),
        }).eq('id', l.id), who.companyId,
      );
      if (upErr) { ok = false; continue; }
      changes.push(fieldChange('unitPriceSen', l.unit_price_sen ?? null, unit), fieldChange('discountSen', l.discount_sen ?? null, disc));
    }
    if (!ok) failed.push(label);
    await recomputeSiTotals(sb, h.id);
    await recomputeSiPaid(sb, h.id);
    if (h.invoice_number) {
      try {
        await resyncSiRevenue(sb, h.invoice_number);
      } catch (e) { /* eslint-disable-next-line no-console */ console.error('[si-revenue] price-after-DO resync failed:', e); }
    }
    await recordEntityAudit(sb, {
      entityType: 'SALES_INVOICE', entityId: h.id, entityDocNo: h.invoice_number, action: 'UPDATE',
      actor: who.actor, companyId: who.companyId, statusSnapshot: h.status,
      note: `Line price updated from ${who.soDocNo} (price after DO): ${String(soLine.item_code ?? '')}`,
      fieldChanges: compactChanges(changes),
    });
    await enqueueEdit(sb, { companyId: who.companyId, docType: 'IV', docId: h.id, newLineIds: [], createdBy: who.actor?.id ?? null });
  }
  return failed;
}

/** After the SO charge line saved, make its one DO line say the same. */
export async function copyChargeLineToDo(
  sb: Db,
  who: Who,
  soItemId: string,
  doLine: DoLineOfSoLine,
  target: AfterDoTarget,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const [{ data: so, error: soErr }, { data: prev, error: prevErr }] = await Promise.all([
    scopeToCompanyId(sb.from('mfg_sales_order_items').select(SO_LINE_COLS).eq('id', soItemId), who.companyId).maybeSingle(),
    scopeToCompanyId(sb.from('delivery_order_items').select('qty, unit_price_sen, discount_sen, description').eq('id', doLine.id), who.companyId).maybeSingle(),
  ]);
  if (soErr || !so) return { ok: false, reason: soErr?.message ?? 'sales order line not found' };
  if (prevErr) return { ok: false, reason: `delivery_order_items: ${prevErr.message}` };
  const l = so as Record<string, unknown>;
  const qty = Number(l.qty ?? 0), unit = Number(l.unit_price_sen ?? 0), disc = Number(l.discount_sen ?? 0), cost = Number(l.unit_cost_sen ?? 0);
  const lineTotal = Math.max(0, qty * unit - disc), lineCost = qty * cost;
  const patch = {
    qty, unit_price_sen: unit, discount_sen: disc, unit_cost_sen: cost,
    line_total_sen: lineTotal, line_cost_sen: lineCost, line_margin_sen: lineTotal - lineCost,
    description: (l.description as string | null) ?? null,
  };
  const { error } = await scopeToCompanyId(sb.from('delivery_order_items').update(patch).eq('id', doLine.id), who.companyId);
  if (error) return { ok: false, reason: error.message };
  await recomputeDoTotals(sb, target.id);
  const p = (prev ?? {}) as Record<string, unknown>;
  await recordEntityAudit(sb, {
    entityType: 'DELIVERY_ORDER', entityId: target.id, entityDocNo: target.do_number, action: 'UPDATE',
    actor: who.actor, companyId: who.companyId, statusSnapshot: target.status,
    note: `Line updated from ${who.soDocNo} (edit after DO): ${String(l.item_code ?? '')}`,
    fieldChanges: compactChanges([
      fieldChange('qty', p.qty ?? null, qty),
      fieldChange('unitPriceSen', p.unit_price_sen ?? null, unit),
      fieldChange('discountSen', p.discount_sen ?? null, disc),
      fieldChange('description', p.description ?? null, patch.description),
    ]),
  });
  await queueDoEdit(sb, who, target.id);
  return { ok: true };
}
