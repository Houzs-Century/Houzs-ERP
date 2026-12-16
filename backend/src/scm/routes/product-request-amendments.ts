import { Hono, type Context } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId, scopeToCompanyId } from '../lib/companyScope';
import { refuseWithoutWriting } from '../lib/no-write-refusal';
import { callerUserId } from '../lib/payment-request';
import { assertAuditWritable, auditUnavailableBody, compactChanges, fieldChange, recordEntityAudit } from '../lib/entity-audit';
import { pcoHasDownstream } from '../lib/pco-downstream';
import { skuCategoryResolver, lineIdentityFields } from '../lib/sku-category';
import { buildVariantSummary } from '../shared';
import { linesRefusal } from '../shared/product-request';
import { canAmend, nextAmendmentStatus, planOrderChanges, type AmendLine, type OrderItem, type OrderOp, type PdrAmendmentStatus } from '../shared/product-request-amendment';
import { LINE_REMARKS_MAX, actorName, isApprover, loadVisible, mayOpen, text } from './product-requests';
import { recomputePcoTotals } from './purchase-consignment-orders';
import { createPoAmendment, type PoAmendmentRaise } from './po-amendments';
import { poInactivePickRefusal } from './po-gates';
import { areaRefusal } from './linked-so-amendments';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped PostgREST rows, the Row of routes/product-requests.ts
type Row = Record<string, any>;
type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Refusal = { error: string; message: string };

export const productRequestAmendments = new Hono<{ Bindings: Env; Variables: Variables }>();
productRequestAmendments.use('*', supabaseAuth);

const COLS = 'id, company_id, request_id, amendment_no, status, reason, old_lines, new_lines, requested_by, requested_by_name, requested_at, decided_by, decided_at, decision_note, po_amendment_id, po_amendment_no, created_at, updated_at';
const LINE_COLS = 'id, line_no, item_code, qty, unit_price_sen, remarks';
const NO_PERM = { error: "You don't have permission to do that." };

const snapshot = (l: Row): AmendLine => ({
  id: String(l.id), line_no: Number(l.line_no), item_code: l.item_code ?? null, qty: Number(l.qty), unit_price_sen: l.unit_price_sen == null ? null : Number(l.unit_price_sen), remarks: l.remarks ?? null,
});

async function loadRequestLines(c: Ctx, companyId: number, requestId: string): Promise<{ lines: Row[] } | { resp: Response }> {
  const { data, error } = await c.get('supabase').from('product_request_lines').select(LINE_COLS)
    .eq('company_id', companyId).eq('request_id', requestId).order('line_no');
  if (error) return { resp: c.json({ error: 'load_failed', reason: error.message }, 500) };
  return { lines: data as Row[] };
}

function readNewLines(raw: unknown, stored: Row[]): { lines: AmendLine[] } | Refusal {
  const rows = Array.isArray(raw) ? (raw as Row[]) : [];
  const count = linesRefusal(rows.length);
  if (count) return count;
  const byId = new Map(stored.map((l) => [String(l.id), l]));
  const lines: AmendLine[] = [];
  for (const [i, r] of rows.entries()) {
    const n = i + 1;
    const id = text(r.id);
    const kept = id ? byId.get(id) : undefined;
    if (id && !kept) return { error: 'unknown_line', message: `Line ${n} is not a line of this request — open it again.` };
    const itemCode = kept ? (kept.item_code ?? null) : text(r.itemCode);
    if (!kept && !itemCode) return { error: 'item_code_required', message: `Line ${n}: pick a SKU from the catalogue.` };
    const qty = Number(r.qty);
    if (!Number.isInteger(qty) || qty <= 0) return { error: 'qty_invalid', message: `Line ${n}: the quantity must be a whole number above zero.` };
    const price = r.unitPriceSen === undefined || r.unitPriceSen === null || r.unitPriceSen === '' ? null : Number(r.unitPriceSen);
    if (price !== null && (!Number.isInteger(price) || price < 0)) return { error: 'price_invalid', message: `Line ${n}: the unit price must be zero or more, in sen.` };
    const remarks = text(r.remarks);
    if (remarks && remarks.length > LINE_REMARKS_MAX) return { error: 'remarks_too_long', message: `Line ${n}: keep the remark to ${LINE_REMARKS_MAX} characters.` };
    lines.push({ id: kept ? String(kept.id) : null, line_no: kept ? Number(kept.line_no) : null, item_code: itemCode, qty, unit_price_sen: price, remarks });
  }
  return { lines };
}

const orderItem = (it: Row): OrderItem => ({ id: String(it.id), item_code: it.item_code ?? null, qty: Number(it.qty), unit_price_sen: Number(it.unit_price_sen ?? 0) });

const sameLines = (a: AmendLine[], b: AmendLine[]): boolean =>
  JSON.stringify(a.map((l) => [l.id, l.qty, l.unit_price_sen, l.remarks])) === JSON.stringify(b.map((l) => [l.id, l.qty, l.unit_price_sen, l.remarks]));

const linesSummary = (lines: readonly AmendLine[]): string => lines.map((l) => `${l.item_code ?? '?'} ×${l.qty}`).join('; ');

async function loadAmendment(c: Ctx, companyId: number, id: string): Promise<{ amd: Row } | { resp: Response }> {
  const { data, error } = await scopeToCompanyId(c.get('supabase').from('product_request_amendments').select(COLS).eq('id', id), companyId).maybeSingle();
  if (error) return { resp: c.json({ error: 'load_failed', reason: error.message }, 500) };
  if (!data) return { resp: c.json({ error: 'not_found', message: 'That amendment is not in the company you are working in.' }, 404) };
  return { amd: data as Row };
}

async function moveAmendment(c: Ctx, companyId: number, amd: Row, to: PdrAmendmentStatus, extra: Row): Promise<{ ok: true } | { resp: Response }> {
  const { data, error } = await scopeToCompanyId(c.get('supabase').from('product_request_amendments')
    .update({ status: to, ...extra, updated_at: new Date().toISOString() }).eq('id', amd.id).eq('status', String(amd.status)), companyId).select('id').maybeSingle();
  if (error) return { resp: c.json({ error: 'save_failed', reason: error.message }, 500) };
  if (!data) return { resp: c.json({ error: 'amendment_moved', message: `${amd.amendment_no} changed a moment ago — open it again.` }, 409) };
  return { ok: true };
}

export const listProductRequestAmendmentsHandler = async (c: Ctx): Promise<Response> => {
  if (!mayOpen(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const requestId = text(c.req.query('requestId'));
  if (!requestId) return c.json({ error: 'request_id_required', message: 'Say which product request.' }, 400);
  const found = await loadVisible(c, requestId);
  if ('resp' in found) return found.resp;
  const { data, error } = await scopeToCompanyId(c.get('supabase').from('product_request_amendments').select(COLS).eq('request_id', requestId), co.companyId)
    .order('created_at', { ascending: false });
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  return c.json({ amendments: data });
};
productRequestAmendments.get('/', listProductRequestAmendmentsHandler);

export const raiseProductRequestAmendmentHandler = async (c: Ctx): Promise<Response> => {
  if (!mayOpen(c)) return refuseWithoutWriting(c, NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return refuseWithoutWriting(c, co.refusal, 409);
  const me = callerUserId(c);
  if (me == null) return refuseWithoutWriting(c, { error: 'no_user', message: 'Sign in again — the amendment needs to know who is asking.' }, 409);
  let body: Row;
  try { body = await c.req.json(); } catch { return refuseWithoutWriting(c, { error: 'invalid_json' }, 400); }
  const requestId = text(body.requestId);
  if (!requestId) return refuseWithoutWriting(c, { error: 'request_id_required', message: 'Say which product request.' }, 400);
  const found = await loadVisible(c, requestId);
  if ('resp' in found) return found.resp;
  const r = found.req;
  if (!canAmend(r.status)) {
    return refuseWithoutWriting(c, { error: 'request_not_amendable', message: `${r.request_no} is ${String(r.status).toLowerCase().replace('_', ' ')} — only an approved request, or one with its order, is amended.` }, 409);
  }
  const stored = await loadRequestLines(c, co.companyId, requestId);
  if ('resp' in stored) return stored.resp;
  const read = readNewLines(body.lines, stored.lines);
  if ('error' in read) return refuseWithoutWriting(c, read, 400);
  const oldLines = stored.lines.map(snapshot);
  if (sameLines(oldLines, read.lines)) return refuseWithoutWriting(c, { error: 'amendment_empty', message: 'Nothing changed — change a qty, price or remark, or add or remove a line first.' }, 400);
  const sb = c.get('supabase');
  for (const l of read.lines.filter((x) => !x.id)) {
    const { data, error } = await sb.from('mfg_products').select('id').eq('company_id', co.companyId).eq('code', l.item_code).maybeSingle();
    if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
    if (!data) return refuseWithoutWriting(c, { error: 'unknown_item', message: `${l.item_code} is not in the catalogue — pick a SKU from the list.` }, 400);
  }
  const { data: prior, error: pErr } = await scopeToCompanyId(sb.from('product_request_amendments').select('id, status').eq('request_id', requestId), co.companyId);
  if (pErr) return c.json({ error: 'load_failed', reason: pErr.message }, 500);
  const priorRows = prior as Row[];
  const open = { error: 'amendment_already_open', message: `${r.request_no} already has an amendment waiting — approve, reject or withdraw it first.` };
  if (priorRows.some((a) => a.status === 'REQUESTED')) return refuseWithoutWriting(c, open, 409);
  const { data: row, error } = await sb.from('product_request_amendments').insert({
    company_id: co.companyId, request_id: requestId, amendment_no: `${r.request_no}/A${priorRows.length + 1}`, status: 'REQUESTED',
    reason: text(body.reason), old_lines: oldLines, new_lines: read.lines, requested_by: me, requested_by_name: actorName(c) || null,
  }).select(COLS).single();
  if (error) {
    if (/uq_pdr_amendment_open|duplicate key/i.test(error.message)) return refuseWithoutWriting(c, open, 409);
    return c.json({ error: 'save_failed', reason: error.message }, 500);
  }
  return c.json({ ok: true, amendment: row }, 201);
};
productRequestAmendments.post('/', raiseProductRequestAmendmentHandler);

async function applyToPco(c: Ctx, companyId: number, pcoId: string, amd: Row, oldLines: AmendLine[], newLines: AmendLine[]): Promise<Refusal | null> {
  const sb = c.get('supabase');
  const { data: pco, error: pErr } = await scopeToCompanyId(sb.from('purchase_consignment_orders').select('id, pc_number, purchase_location_id').eq('id', pcoId), companyId).maybeSingle();
  if (pErr || !pco) return { error: 'pco_not_found', message: pErr?.message ?? 'The PC Order of this request is not in the company you are working in.' };
  const denied = await areaRefusal(c, 'scm.consignment.po_orders', 'PC Orders');
  if (denied) return { error: 'pco_area_denied', message: `${pco.pc_number} could not be amended, so nothing was saved. ${denied}` };
  const lock = await pcoHasDownstream(sb, pcoId);
  if (lock) return lock;
  const { data: items, error: iErr } = await scopeToCompanyId(sb.from('purchase_consignment_order_items')
    .select('*').eq('purchase_consignment_order_id', pcoId), companyId).order('created_at').order('id');
  if (iErr) return { error: 'load_failed', message: iErr.message };
  const itemRows = items as Row[];
  const plan = planOrderChanges({ oldLines, newLines, orderItems: itemRows.map(orderItem), orderNo: String(pco.pc_number) });
  if (!plan.ok) return plan.refusal;
  const byId = new Map(itemRows.map((it) => [String(it.id), it]));
  const adds = plan.ops.filter((op): op is Extract<OrderOp, { kind: 'add' }> => op.kind === 'add');
  // Each write pushes the step that undoes it; a failed write runs them newest first, so the PC Order is not left half-changed.
  const undo: Array<() => PromiseLike<unknown>> = [];
  const fail = async (message: string): Promise<Refusal> => {
    const lost: string[] = [];
    for (const step of undo.reverse()) {
      const r = (await step()) as { error?: { message: string } | null } | undefined;
      if (r?.error) lost.push(r.error.message);
    }
    return { error: "save_failed", message: lost.length ? `${message} Could not restore: ${lost.join("; ")}.` : message };
  };
  if (adds.length > 0) {
    const inactive = await poInactivePickRefusal(sb, companyId, adds.map((a) => ({ materialKind: 'mfg_product', itemCode: a.itemCode })));
    if (inactive) return inactive;
    const groupOf = await skuCategoryResolver(sb, adds.map((a) => ({ materialKind: 'mfg_product', itemCode: a.itemCode })), companyId);
    const { data: skus, error: sErr } = await sb.from('mfg_products').select('code, name').eq('company_id', companyId).in('code', adds.map((a) => a.itemCode));
    if (sErr) return { error: 'load_failed', message: sErr.message };
    const names = new Map((skus as Row[]).map((s) => [String(s.code), String(s.name ?? s.code)]));
    const { data: inserted, error } = await sb.from('purchase_consignment_order_items').insert(adds.map((a) => ({
      company_id: companyId, purchase_consignment_order_id: pcoId, material_kind: 'mfg_product', item_code: a.itemCode,
      material_name: names.get(a.itemCode) ?? a.itemCode, qty: a.qty, unit_price_sen: a.unitPriceSen, line_total_sen: a.qty * a.unitPriceSen,
      discount_sen: 0, notes: a.remarks, uom: 'UNIT', warehouse_id: pco.purchase_location_id ?? null,
      ...lineIdentityFields(groupOf, { materialKind: 'mfg_product', itemCode: a.itemCode, variants: null, itemGroup: 'others' }, buildVariantSummary),
    }))).select('id');
    if (error) return fail(error.message);
    const addedIds = (inserted as Row[]).map((r) => String(r.id));
    undo.push(() => scopeToCompanyId(sb.from('purchase_consignment_order_items').delete().in('id', addedIds), companyId));
  }
  for (const op of plan.ops) {
    if (op.kind === 'update') {
      const before = byId.get(op.itemId) as Row;
      const discount = Number(before.discount_sen ?? 0);
      const { error } = await scopeToCompanyId(sb.from('purchase_consignment_order_items')
        .update({ qty: op.qty, unit_price_sen: op.unitPriceSen, line_total_sen: op.qty * op.unitPriceSen - discount }).eq('id', op.itemId), companyId);
      if (error) return fail(error.message);
      undo.push(() => scopeToCompanyId(sb.from('purchase_consignment_order_items')
        .update({ qty: before.qty, unit_price_sen: before.unit_price_sen, line_total_sen: before.line_total_sen }).eq('id', op.itemId), companyId));
    }
    if (op.kind === 'remove') {
      const before = byId.get(op.itemId) as Row;
      const { error } = await scopeToCompanyId(sb.from('purchase_consignment_order_items').delete().eq('id', op.itemId), companyId);
      if (error) return fail(error.message);
      undo.push(() => sb.from('purchase_consignment_order_items').insert(before));
    }
  }
  await recomputePcoTotals(sb, pcoId);
  await recordEntityAudit(sb, {
    entityType: 'PC_ORDER', entityId: pcoId, entityDocNo: String(pco.pc_number), action: 'UPDATE', actor: c.get('houzsUser'), companyId,
    note: `From ${amd.amendment_no}`, fieldChanges: compactChanges([fieldChange('products', linesSummary(oldLines), linesSummary(newLines))]),
  });
  return null;
}

async function raisePoAmendment(c: Ctx, companyId: number, poId: string, amd: Row, oldLines: AmendLine[], newLines: AmendLine[]): Promise<{ refusal: Refusal } | { id: string | null; no: string | null }> {
  const sb = c.get('supabase');
  const { data: po, error: pErr } = await scopeToCompanyId(sb.from('purchase_orders').select('id, po_number').eq('id', poId), companyId).maybeSingle();
  if (pErr || !po) return { refusal: { error: 'po_not_found', message: pErr?.message ?? 'The Purchase Order of this request is not in the company you are working in.' } };
  const { data: items, error: iErr } = await scopeToCompanyId(sb.from('purchase_order_items')
    .select('id, item_code, qty, unit_price_sen').eq('purchase_order_id', poId), companyId).order('line_no').order('id');
  if (iErr) return { refusal: { error: 'load_failed', message: iErr.message } };
  const itemRows = items as Row[];
  const plan = planOrderChanges({ oldLines, newLines, orderItems: itemRows.map(orderItem), orderNo: String(po.po_number) });
  if (!plan.ok) return { refusal: plan.refusal };
  if (plan.ops.length === 0) return { id: null, no: null };
  const denied = await areaRefusal(c, 'scm.procurement.po', 'Purchase Orders');
  if (denied) return { refusal: { error: 'po_area_denied', message: `${po.po_number} could not be amended, so nothing was saved. ${denied}` } };
  const byId = new Map(itemRows.map((it) => [String(it.id), it]));
  const old = (id: string) => { const it = byId.get(id); return { item_code: it?.item_code ?? null, qty: it?.qty ?? null, unit_price_sen: it?.unit_price_sen ?? null }; };
  const lines: NonNullable<PoAmendmentRaise['lines']> = plan.ops.map((op) => {
    if (op.kind === 'remove') return { purchaseOrderItemId: op.itemId, changeType: 'REMOVE', oldSnapshot: old(op.itemId) };
    if (op.kind === 'add') return { changeType: 'ADD', newMaterialCode: op.itemCode, newQty: op.qty, newUnitPriceSen: op.unitPriceSen };
    return { purchaseOrderItemId: op.itemId, changeType: op.qty !== Number(byId.get(op.itemId)?.qty) ? 'QTY' : 'PRICE', newQty: op.qty, newUnitPriceSen: op.unitPriceSen, oldSnapshot: old(op.itemId) };
  });
  const res = await createPoAmendment(c, { poId, reason: `From ${amd.amendment_no}`, lines });
  const answer = (await res.json()) as { amendment?: { id: string; amendment_no: string }; message?: string; reason?: string; error?: string };
  if (!res.ok || !answer.amendment) {
    return { refusal: { error: answer.error ?? 'po_amendment_failed', message: `${po.po_number} could not be amended, so nothing was saved. ${answer.message ?? answer.reason ?? `The server answered ${res.status}.`}` } };
  }
  return { id: answer.amendment.id, no: answer.amendment.amendment_no };
}

async function replaceRequestLines(c: Ctx, companyId: number, requestId: string, oldLines: AmendLine[], newLines: AmendLine[]): Promise<string | null> {
  const sb = c.get('supabase');
  const keep = new Set(newLines.map((l) => l.id).filter(Boolean));
  for (const l of oldLines.filter((x) => !keep.has(x.id))) {
    const { error } = await sb.from('product_request_lines').delete().eq('company_id', companyId).eq('request_id', requestId).eq('id', l.id);
    if (error) return error.message;
  }
  const before = new Map(oldLines.map((l) => [l.id, l]));
  for (const l of newLines.filter((x) => x.id)) {
    const was = before.get(l.id);
    if (was && was.qty === l.qty && was.unit_price_sen === l.unit_price_sen && was.remarks === l.remarks) continue;
    const { error } = await sb.from('product_request_lines').update({ qty: l.qty, unit_price_sen: l.unit_price_sen, remarks: l.remarks, updated_at: new Date().toISOString() })
      .eq('company_id', companyId).eq('request_id', requestId).eq('id', l.id);
    if (error) return error.message;
  }
  const added = newLines.filter((x) => !x.id);
  if (added.length === 0) return null;
  const current = await loadRequestLines(c, companyId, requestId);
  if ('resp' in current) return 'the request lines could not be read';
  const { data: skus, error: sErr } = await sb.from('mfg_products').select('code, category, model_id').eq('company_id', companyId).in('code', added.map((l) => l.item_code));
  if (sErr) return sErr.message;
  const byCode = new Map((skus as Row[]).map((s) => [String(s.code), s]));
  const next = current.lines.reduce((m, l) => Math.max(m, Number(l.line_no)), 0);
  const { error } = await sb.from('product_request_lines').insert(added.map((l, i) => {
    const sku = byCode.get(String(l.item_code));
    return {
      company_id: companyId, request_id: requestId, line_no: next + i + 1, item_code: l.item_code, proposed_model_name: null,
      model_id: sku?.model_id ?? null, category: String(sku?.category ?? 'SOFA').toUpperCase(), qty: l.qty, unit_price_sen: l.unit_price_sen, remarks: l.remarks,
    };
  }));
  return error ? error.message : null;
}

export const approveProductRequestAmendmentHandler = async (c: Ctx): Promise<Response> => {
  if (!isApprover(c)) return refuseWithoutWriting(c, NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return refuseWithoutWriting(c, co.refusal, 409);
  const loaded = await loadAmendment(c, co.companyId, c.req.param('id') ?? '');
  if ('resp' in loaded) return loaded.resp;
  const amd = loaded.amd;
  if (!nextAmendmentStatus(amd.status, 'approve')) return refuseWithoutWriting(c, { error: 'bad_transition', message: `${amd.amendment_no} is ${String(amd.status).toLowerCase()} — only a waiting amendment is approved.` }, 409);
  const found = await loadVisible(c, String(amd.request_id));
  if ('resp' in found) return found.resp;
  const r = found.req;
  if (!canAmend(r.status)) return refuseWithoutWriting(c, { error: 'request_not_amendable', message: `${r.request_no} is ${String(r.status).toLowerCase().replace('_', ' ')} — it can no longer be amended.` }, 409);
  const sb = c.get('supabase');
  const pf = await assertAuditWritable(sb, { entityType: 'PRODUCT_REQUEST', entityId: String(r.id), action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return refuseWithoutWriting(c, auditUnavailableBody(), 409);
  const claimed = await moveAmendment(c, co.companyId, amd, 'APPROVED', { decided_by: actorName(c) || null, decided_at: new Date().toISOString() });
  if ('resp' in claimed) return claimed.resp;
  const oldLines = amd.old_lines as AmendLine[];
  const newLines = amd.new_lines as AmendLine[];
  let poAmendment: { id: string | null; no: string | null } = { id: null, no: null };
  let refusal: Refusal | null = null;
  if (r.status === 'PCO_ISSUED' && r.pco_id) refusal = await applyToPco(c, co.companyId, String(r.pco_id), amd, oldLines, newLines);
  if (r.status === 'PO_ISSUED' && r.po_id) {
    const raised = await raisePoAmendment(c, co.companyId, String(r.po_id), amd, oldLines, newLines);
    if ('refusal' in raised) refusal = raised.refusal; else poAmendment = raised;
  }
  if (refusal) {
    await moveAmendment(c, co.companyId, { ...amd, status: 'APPROVED' }, 'REQUESTED', { decided_by: null, decided_at: null });
    return refuseWithoutWriting(c, refusal, 409);
  }
  const lineErr = await replaceRequestLines(c, co.companyId, String(r.id), oldLines, newLines);
  if (lineErr) return c.json({ error: 'save_failed', reason: lineErr }, 500);
  if (poAmendment.id) {
    await scopeToCompanyId(sb.from('product_request_amendments').update({ po_amendment_id: poAmendment.id, po_amendment_no: poAmendment.no }).eq('id', amd.id), co.companyId);
  }
  await recordEntityAudit(sb, {
    entityType: 'PRODUCT_REQUEST', entityId: String(r.id), entityDocNo: String(r.request_no), action: 'UPDATE',
    actor: c.get('houzsUser'), companyId: co.companyId, statusSnapshot: String(r.status), note: String(amd.amendment_no),
    fieldChanges: compactChanges([fieldChange('products', linesSummary(oldLines), linesSummary(newLines)), fieldChange('poAmendmentNo', null, poAmendment.no)]),
  });
  return c.json({ ok: true, poAmendmentNo: poAmendment.no });
};
productRequestAmendments.patch('/:id/approve', approveProductRequestAmendmentHandler);

export const rejectProductRequestAmendmentHandler = async (c: Ctx): Promise<Response> => {
  if (!isApprover(c)) return refuseWithoutWriting(c, NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return refuseWithoutWriting(c, co.refusal, 409);
  let body: Row;
  try { body = await c.req.json(); } catch { return refuseWithoutWriting(c, { error: 'invalid_json' }, 400); }
  const note = text(body.note);
  if (!note) return refuseWithoutWriting(c, { error: 'note_required', message: 'Say why it is rejected — the requester reads it.' }, 400);
  const loaded = await loadAmendment(c, co.companyId, c.req.param('id') ?? '');
  if ('resp' in loaded) return loaded.resp;
  const amd = loaded.amd;
  if (!nextAmendmentStatus(amd.status, 'reject')) return refuseWithoutWriting(c, { error: 'bad_transition', message: `${amd.amendment_no} is ${String(amd.status).toLowerCase()} — only a waiting amendment is rejected.` }, 409);
  const moved = await moveAmendment(c, co.companyId, amd, 'REJECTED', { decided_by: actorName(c) || null, decided_at: new Date().toISOString(), decision_note: note });
  if ('resp' in moved) return moved.resp;
  return c.json({ ok: true });
};
productRequestAmendments.patch('/:id/reject', rejectProductRequestAmendmentHandler);

export const withdrawProductRequestAmendmentHandler = async (c: Ctx): Promise<Response> => {
  if (!mayOpen(c)) return refuseWithoutWriting(c, NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return refuseWithoutWriting(c, co.refusal, 409);
  const loaded = await loadAmendment(c, co.companyId, c.req.param('id') ?? '');
  if ('resp' in loaded) return loaded.resp;
  const amd = loaded.amd;
  if (!isApprover(c) && Number(amd.requested_by) !== callerUserId(c)) {
    return refuseWithoutWriting(c, { error: 'not_yours', message: 'Only the person who raised the amendment, or the Purchaser, can withdraw it.' }, 403);
  }
  if (!nextAmendmentStatus(amd.status, 'withdraw')) return refuseWithoutWriting(c, { error: 'bad_transition', message: `${amd.amendment_no} is ${String(amd.status).toLowerCase()} — only a waiting amendment is withdrawn.` }, 409);
  const moved = await moveAmendment(c, co.companyId, amd, 'WITHDRAWN', {});
  if ('resp' in moved) return moved.resp;
  return c.json({ ok: true });
};
productRequestAmendments.patch('/:id/withdraw', withdrawProductRequestAmendmentHandler);
