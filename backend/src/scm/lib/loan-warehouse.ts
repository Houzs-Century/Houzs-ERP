import { scopeToCompanyId, scopeToCompanyIdOrOpen } from './companyScope';
import { writeMovements } from './inventory-movements';
import { pairReversalRows, type DocMove } from './reversal-pairing';
import { reconcileUncostedAfterIn } from './oversell-retrocost';
import { chunkIn } from './paginate-all';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM PostgREST client is untyped at every call site in this tree.
type Sb = any;

/** `scm.warehouses.type` of the hidden per-company ON LOAN warehouse (owner 2026-12-08). */
export const LOAN_WAREHOUSE_TYPE = 'loan';

export function isLoanWarehouseType(type: string | null | undefined): boolean {
  return String(type ?? '').toLowerCase() === LOAN_WAREHOUSE_TYPE;
}

export type LoanWarehouseRead = { ok: true; id: string | null } | { ok: false; reason: string };

/**
 * The company's ON LOAN warehouse, or null when that company has none (the
 * loan flow is then off for it). A read failure is not "none": it is returned
 * as ok:false so a caller never posts to the wrong place.
 */
export async function loanWarehouseId(sb: Sb, companyId: number | null): Promise<LoanWarehouseRead> {
  if (companyId === null) return { ok: true, id: null };
  const { data, error } = await scopeToCompanyId(sb.from('warehouses').select('id, code')
    .eq('type', LOAN_WAREHOUSE_TYPE), companyId).order('code', { ascending: true }).limit(1);
  if (error) return { ok: false, reason: `the ON LOAN warehouse could not be read: ${error.message ?? String(error)}` };
  const row = ((data ?? []) as Array<{ id: string }>)[0];
  return { ok: true, id: row?.id ?? null };
}

export type LoanDocMove = {
  id: string;
  movement_type: string;
  warehouse_id: string;
  item_code: string;
  variant_key: string | null;
  batch_no?: string | null;
  qty: number;
  unit_cost_sen?: number | null;
  total_cost_sen?: number | null;
  product_name?: string | null;
  created_at?: string | null;
  reverses_movement_id?: string | null;
};

/** 'note': goods leave the source warehouses and must sit in ON LOAN.
 *  'return': goods come back to a warehouse and must leave ON LOAN. */
export type LoanLegMode = 'note' | 'return';

export type LoanLegRow = {
  movement_type: 'IN' | 'OUT';
  item_code: string;
  variant_key: string;
  product_name: string | null;
  qty: number;
  unit_cost_sen: number | null;
  batch_no: string | null;
};

const valueOf = (m: LoanDocMove): number => {
  const total = Number(m.total_cost_sen ?? NaN);
  if (Number.isFinite(total)) return total;
  return Number(m.qty ?? 0) * Number(m.unit_cost_sen ?? 0);
};

/**
 * PURE. What the ON LOAN warehouse must receive or give up so it mirrors the
 * document's source-warehouse movements exactly, per item and variant.
 *
 * note:   loan net IN  must equal source net OUT. An IN carries the value that
 *         left the source (so the books do not change), an OUT undoes this
 *         note's own loan INs (the caller names them).
 * return: loan net OUT must equal source net IN. An OUT takes the units the
 *         note put on loan (the caller names them), an IN undoes this return's
 *         own loan OUTs.
 */
export function planLoanLeg(moves: readonly LoanDocMove[], loanWh: string, mode: LoanLegMode): LoanLegRow[] {
  type Acc = { srcQty: number; srcValue: number; loanQty: number; loanValue: number; name: string | null; batches: Set<string> };
  const acc = new Map<string, Acc>();
  for (const m of moves) {
    const qty = Number(m.qty ?? 0);
    if (qty <= 0 || (m.movement_type !== 'IN' && m.movement_type !== 'OUT')) continue;
    const k = `${m.item_code}::${m.variant_key ?? ''}`;
    let a = acc.get(k);
    if (!a) { a = { srcQty: 0, srcValue: 0, loanQty: 0, loanValue: 0, name: null, batches: new Set() }; acc.set(k, a); }
    if (!a.name && m.product_name) a.name = m.product_name;
    const value = valueOf(m);
    const isIn = m.movement_type === 'IN';
    if (m.warehouse_id === loanWh) {
      const sign = (mode === 'note') === isIn ? 1 : -1;
      a.loanQty += sign * qty;
      a.loanValue += sign * value;
    } else {
      const sign = (mode === 'note') === isIn ? -1 : 1;
      a.srcQty += sign * qty;
      a.srcValue += sign * value;
      if (sign > 0) a.batches.add(m.batch_no ?? '');
    }
  }
  const out: LoanLegRow[] = [];
  for (const [k, a] of [...acc.entries()].sort(([x], [y]) => x.localeCompare(y))) {
    const delta = a.srcQty - a.loanQty;
    if (delta === 0) continue;
    const [item_code, variant_key] = k.split('::') as [string, string];
    const batch = a.batches.size === 1 ? ([...a.batches][0] || null) : null;
    const growsLoan = mode === 'note' ? delta > 0 : delta < 0;
    const qty = Math.abs(delta);
    const unitCost = mode === 'note' && delta > 0
      ? Math.max(0, Math.round((a.srcValue - a.loanValue) / qty))
      : null;
    out.push({
      movement_type: growsLoan ? 'IN' : 'OUT',
      item_code, variant_key, product_name: a.name, qty,
      unit_cost_sen: unitCost,
      batch_no: growsLoan && mode === 'note' ? batch : null,
    });
  }
  return out;
}

/** PURE. Units of an item the given loan lots still hold. */
export function loanUnitsLeft(lots: ReadonlyArray<{ item_code: string; variant_key: string | null; qty_remaining: number }>): Map<string, number> {
  const m = new Map<string, number>();
  for (const l of lots) {
    const k = `${l.item_code}::${l.variant_key ?? ''}`;
    m.set(k, (m.get(k) ?? 0) + Math.max(0, Number(l.qty_remaining ?? 0)));
  }
  return m;
}

const MOVE_COLS = 'id, movement_type, warehouse_id, item_code, variant_key, batch_no, qty, unit_cost_sen, total_cost_sen, product_name, created_at, reverses_movement_id';

async function readDocMoves(sb: Sb, docIds: readonly string[], types: readonly string[], companyId: number | null): Promise<{ ok: true; rows: LoanDocMove[] } | { ok: false; reason: string }> {
  if (docIds.length === 0) return { ok: true, rows: [] };
  const { data, error } = await scopeToCompanyIdOrOpen(sb.from('inventory_movements').select(MOVE_COLS)
    .in('source_doc_id', [...docIds]).in('source_doc_type', [...types]), companyId);
  if (error) return { ok: false, reason: `the document's stock movements could not be read: ${error.message ?? String(error)}` };
  return { ok: true, rows: (data ?? []) as LoanDocMove[] };
}

export type LoanLegArgs = {
  mode: LoanLegMode;
  docId: string;
  docNo: string;
  cancelled: boolean;
  companyId: number | null;
  loanWh: string;
  performedBy: string | null;
  docTypes: readonly string[];
  noteIds: readonly string[];
};

/**
 * Bring the ON LOAN warehouse in line with what the document did to the source
 * warehouses. Runs after the source-side movements are written; reads them back
 * fresh, so a re-run is a no-op and a partial earlier run heals.
 * Every reversing row names the movement it undoes, so the FIFO trigger puts
 * the units back exactly (migration 20261201T2100).
 */
export async function syncLoanLeg(sb: Sb, args: LoanLegArgs): Promise<{ errors: string[]; wrote: number }> {
  const fail = (reason: string) => ({ errors: [reason], wrote: 0 });
  const own = await readDocMoves(sb, [args.docId], args.docTypes, args.companyId);
  if (!own.ok) return fail(own.reason);
  const plan = planLoanLeg(own.rows, args.loanWh, args.mode);
  if (plan.length === 0) return { errors: [], wrote: 0 };

  const pool: DocMove[] = own.rows.filter((m) => m.warehouse_id === args.loanWh) as DocMove[];
  const takesFromNotes = args.mode === 'return' && plan.some((r) => r.movement_type === 'OUT');
  if (takesFromNotes) {
    const notes = await readDocMoves(sb, args.noteIds, ['STOCK_TRANSFER'], args.companyId);
    if (!notes.ok) return fail(notes.reason);
    const noteLoanIns = notes.rows.filter((m) => m.warehouse_id === args.loanWh && m.movement_type === 'IN' && !m.reverses_movement_id);
    const ids = noteLoanIns.map((m) => m.id);
    const named = await chunkIn<{ id: string; movement_type: string; warehouse_id: string; item_code: string; variant_key: string | null; qty: number; reverses_movement_id: string }>(ids, (batch, from, to) =>
      sb.from('inventory_movements').select('id, movement_type, warehouse_id, item_code, variant_key, qty, reverses_movement_id')
        .in('reverses_movement_id', batch).order('id').range(from, to));
    if (named.error) return fail(`the loan units already taken back could not be read: ${named.error.message}`);
    pool.push(...(noteLoanIns as DocMove[]), ...(named.data as DocMove[]).filter((r) => !pool.some((p) => p.id === r.id)));
  }

  const rows = plan.map((r) => ({
    movement_type: r.movement_type,
    warehouse_id: args.loanWh,
    item_code: r.item_code,
    variant_key: r.variant_key,
    product_name: r.product_name,
    qty: r.qty,
    ...(r.unit_cost_sen !== null ? { unit_cost_sen: r.unit_cost_sen } : {}),
    ...(r.batch_no ? { batch_no: r.batch_no } : {}),
    source_doc_type: 'STOCK_TRANSFER' as const,
    source_doc_id: args.docId,
    source_doc_no: args.cancelled ? `${args.docNo}-CANCEL` : args.docNo,
    performed_by: args.performedBy,
    notes: loanNote(args.mode, r.movement_type, args.cancelled),
  }));
  const paired = pairReversalRows(rows, pool);
  const res = await writeMovements(sb, paired, args.companyId);
  if (!res.ok) return fail(res.reason ?? 'the ON LOAN warehouse movement could not be written');
  await reconcileUncostedAfterIn(sb, paired, args.performedBy);
  return { errors: [], wrote: paired.length };
}

function loanNote(mode: LoanLegMode, dir: 'IN' | 'OUT', cancelled: boolean): string {
  if (mode === 'note') {
    if (dir === 'IN') return 'Consignment Note: goods on loan to the customer';
    return cancelled ? 'Consignment Note cancelled: goods off loan' : 'Consignment Note line reduced: goods off loan';
  }
  if (dir === 'OUT') return 'Consignment Return: goods back from loan';
  return cancelled ? 'Consignment Return cancelled: goods on loan again' : 'Consignment Return line reduced: goods on loan again';
}

/**
 * Before a document takes units out of ON LOAN: does each item still have the
 * units on the lots the given notes' loan INs created? A unit a customer
 * already bought (shipped on a DO from ON LOAN) is not there any more. Returns
 * a message naming the item, or null when every unit is there.
 */
export async function loanUnitsShort(
  sb: Sb,
  args: { loanWh: string; noteIds: readonly string[]; companyId: number | null; need: ReadonlyMap<string, number> },
): Promise<string | null> {
  if (args.need.size === 0 || args.noteIds.length === 0) return null;
  const notes = await readDocMoves(sb, args.noteIds, ['STOCK_TRANSFER'], args.companyId);
  if (!notes.ok) return notes.reason;
  const ins = notes.rows.filter((m) => m.warehouse_id === args.loanWh && m.movement_type === 'IN').map((m) => m.id);
  const lots = await chunkIn<{ item_code: string; variant_key: string | null; qty_remaining: number }>(ins, (batch, from, to) =>
    scopeToCompanyIdOrOpen(sb.from('inventory_lots').select('item_code, variant_key, qty_remaining')
      .in('movement_id', batch), args.companyId).order('id').range(from, to));
  if (lots.error) return `the units on loan could not be read: ${lots.error.message}`;
  const left = loanUnitsLeft(lots.data);
  for (const [k, n] of args.need) {
    const have = left.get(k) ?? 0;
    if (have < n) {
      const item = k.split('::')[0];
      return `Only ${have} of ${n} x ${item} are still on loan. The rest were already sold to the customer on a Delivery Order, so they cannot come back from ON LOAN.`;
    }
  }
  return null;
}

/** Did any of these notes put goods into ON LOAN? A note posted before the
 *  loan warehouse existed did not, and its returns keep the old behaviour. */
export async function notesUsedLoan(
  sb: Sb, args: { loanWh: string; noteIds: readonly string[]; companyId: number | null },
): Promise<{ ok: true; used: boolean } | { ok: false; reason: string }> {
  if (args.noteIds.length === 0) return { ok: true, used: false };
  const { count, error } = await scopeToCompanyIdOrOpen(sb.from('inventory_movements').select('id', { head: true, count: 'exact' })
    .in('source_doc_id', [...args.noteIds]).eq('warehouse_id', args.loanWh), args.companyId);
  if (error) return { ok: false, reason: `the ON LOAN movements could not be read: ${error.message ?? String(error)}` };
  return { ok: true, used: (count ?? 0) > 0 };
}

/** The Consignment Notes a return draws on: its header note plus every note
 *  its lines point at. */
export async function returnNoteIds(
  sb: Sb, returnId: string, headerNoteId: string | null,
): Promise<{ ok: true; ids: string[] } | { ok: false; reason: string }> {
  const ids = new Set<string>(headerNoteId ? [headerNoteId] : []);
  const { data: lines, error } = await sb.from('consignment_delivery_return_items')
    .select('consignment_do_item_id').eq('consignment_delivery_return_id', returnId);
  if (error) return { ok: false, reason: `the return lines could not be read: ${error.message ?? String(error)}` };
  const itemIds = [...new Set(((lines ?? []) as Array<{ consignment_do_item_id: string | null }>)
    .map((l) => l.consignment_do_item_id).filter((x): x is string => !!x))];
  if (itemIds.length > 0) {
    const { data: noteLines, error: nErr } = await sb.from('consignment_delivery_order_items')
      .select('consignment_delivery_order_id').in('id', itemIds);
    if (nErr) return { ok: false, reason: `the note lines could not be read: ${nErr.message ?? String(nErr)}` };
    for (const n of (noteLines ?? []) as Array<{ consignment_delivery_order_id: string | null }>) {
      if (n.consignment_delivery_order_id) ids.add(n.consignment_delivery_order_id);
    }
  }
  return { ok: true, ids: [...ids] };
}

export type LoanExitCnLine = { id: string; so_item_id: string | null; item_code: string; qty: number | null; consignment_delivery_order_id: string };

export type LoanExit = { warehouseId: string; lentQty: number };

/**
 * PURE. Exit A (owner 2026-12-08): the SO lines whose goods are already with the
 * customer on loan. A note line counts when it names the SO line, the note is
 * shipped and not cancelled, the loaned item is the item sold, the note really
 * put goods into ON LOAN, and the line is not fully returned. Returns SO line id
 * -> the ON LOAN warehouse and how many units its notes still have out on loan.
 */
export function pickLoanExits(
  soItems: ReadonlyMap<string, { item_code: string }>,
  cnLines: readonly LoanExitCnLine[],
  cnHeads: ReadonlyMap<string, { status: string | null; company_id: number | null }>,
  loanWhByCompany: ReadonlyMap<number, string>,
  notesOnLoan: ReadonlySet<string>,
  returnedByCnLine: ReadonlyMap<string, number>,
  shippedStates: readonly string[],
): Map<string, LoanExit> {
  const out = new Map<string, LoanExit>();
  for (const l of cnLines) {
    if (!l.so_item_id) continue;
    const so = soItems.get(l.so_item_id);
    const head = cnHeads.get(l.consignment_delivery_order_id);
    if (!so || !head || head.company_id === null) continue;
    if (!shippedStates.includes(String(head.status ?? '').toUpperCase())) continue;
    if (so.item_code !== l.item_code) continue;
    if (!notesOnLoan.has(l.consignment_delivery_order_id)) continue;
    const out1 = Number(l.qty ?? 0) - (returnedByCnLine.get(l.id) ?? 0);
    if (out1 <= 0) continue;
    const wh = loanWhByCompany.get(head.company_id);
    if (!wh) continue;
    const cur = out.get(l.so_item_id);
    if (cur) cur.lentQty += out1;
    else out.set(l.so_item_id, { warehouseId: wh, lentQty: out1 });
  }
  return out;
}

export type LoanExitRead = { ok: true; exits: Map<string, LoanExit> } | { ok: false; reason: string };

/** Reads for pickLoanExits. A failed read is returned, never read as "no loan":
 *  shipping the line from its own warehouse would deduct the lent units twice.
 *  `itemCodeAfter` holds the item of an SO line that is about to change (empty: as saved). */
export async function loadLoanExits(
  sb: Sb, soItemIds: readonly string[], shippedStates: readonly string[], itemCodeAfter: ReadonlyMap<string, string>,
): Promise<LoanExitRead> {
  const none: LoanExitRead = { ok: true, exits: new Map() };
  const soIds = [...new Set(soItemIds)];
  if (soIds.length === 0) return none;
  const fail = (what: string, message: string): LoanExitRead => ({
    ok: false, reason: `Could not read which units are on loan to the customer (${what}: ${message}), so no stock was moved. Try again.`,
  });
  const cn = await chunkIn<LoanExitCnLine>(soIds, (batch, from, to) => sb.from('consignment_delivery_order_items')
    .select('id, so_item_id, item_code, qty, consignment_delivery_order_id').in('so_item_id', batch).order('id').range(from, to));
  if (cn.error) return fail('Consignment Note lines', cn.error.message);
  if (cn.data.length === 0) return none;
  const linkedSo = [...new Set(cn.data.map((l) => l.so_item_id).filter((x): x is string => !!x))];
  const soRows = await chunkIn<{ id: string; item_code: string | null }>(linkedSo, (batch, from, to) =>
    sb.from('mfg_sales_order_items').select('id, item_code').in('id', batch).order('id').range(from, to));
  if (soRows.error) return fail('sales order lines', soRows.error.message);
  const soItems = new Map<string, { item_code: string }>();
  for (const r of soRows.data) {
    const code = itemCodeAfter.get(r.id) ?? r.item_code;
    if (code) soItems.set(r.id, { item_code: code });
  }
  const noteIds = [...new Set(cn.data.map((l) => l.consignment_delivery_order_id))];
  const heads = await chunkIn<{ id: string; status: string | null; company_id: number | null }>(noteIds, (batch, from, to) =>
    sb.from('consignment_delivery_orders').select('id, status, company_id').in('id', batch).order('id').range(from, to));
  if (heads.error) return fail('Consignment Notes', heads.error.message);
  const { data: whs, error: whErr } = await sb.from('warehouses').select('id, company_id, code').eq('type', LOAN_WAREHOUSE_TYPE).order('code');
  if (whErr) return fail('ON LOAN warehouse', String(whErr.message));
  const loanWhByCompany = new Map<number, string>();
  for (const w of (whs ?? []) as Array<{ id: string; company_id: number | null }>) {
    if (w.company_id !== null && !loanWhByCompany.has(w.company_id)) loanWhByCompany.set(w.company_id, w.id);
  }
  if (loanWhByCompany.size === 0) return none;
  const onLoan = await chunkIn<{ source_doc_id: string }>(noteIds, (batch, from, to) => sb.from('inventory_movements')
    .select('source_doc_id').in('source_doc_id', batch).in('warehouse_id', [...loanWhByCompany.values()])
    .eq('movement_type', 'IN').order('id').range(from, to));
  if (onLoan.error) return fail('loan movements', onLoan.error.message);
  const cnLineIds = cn.data.map((l) => l.id);
  const ret = await chunkIn<{ consignment_do_item_id: string; qty_returned: number | null; consignment_delivery_return_id: string }>(cnLineIds, (batch, from, to) =>
    sb.from('consignment_delivery_return_items').select('consignment_do_item_id, qty_returned, consignment_delivery_return_id')
      .in('consignment_do_item_id', batch).order('id').range(from, to));
  if (ret.error) return fail('Consignment Return lines', ret.error.message);
  const returnIds = [...new Set(ret.data.map((r) => r.consignment_delivery_return_id))];
  const retHeads = await chunkIn<{ id: string; status: string | null }>(returnIds, (batch, from, to) =>
    sb.from('consignment_delivery_returns').select('id, status').in('id', batch).order('id').range(from, to));
  if (retHeads.error) return fail('Consignment Returns', retHeads.error.message);
  const liveReturns = new Set(retHeads.data.filter((r) => String(r.status ?? '').toUpperCase() !== 'CANCELLED').map((r) => r.id));
  const returned = new Map<string, number>();
  for (const r of ret.data) {
    if (!liveReturns.has(r.consignment_delivery_return_id)) continue;
    returned.set(r.consignment_do_item_id, (returned.get(r.consignment_do_item_id) ?? 0) + Number(r.qty_returned ?? 0));
  }
  return {
    ok: true,
    exits: pickLoanExits(
      soItems, cn.data, new Map(heads.data.map((h) => [h.id, h])), loanWhByCompany,
      new Set(onLoan.data.map((m) => m.source_doc_id)), returned, shippedStates,
    ),
  };
}

export type OtherDoLoanLine = { deliveryOrderId: string; soItemId: string; itemCode: string; qty: number };
export type OtherDoLoanMove = { deliveryOrderId: string; itemCode: string; movementType: string; qty: number };

/**
 * PURE. Units of each SO line that OTHER delivery orders already took out of
 * ON LOAN: per DO and item, the net OUT of the loan warehouse, shared over that
 * DO's lines of the item in line order, each capped by its own qty.
 */
export function loanTakenByOtherDos(lines: readonly OtherDoLoanLine[], moves: readonly OtherDoLoanMove[]): Map<string, number> {
  const net = new Map<string, number>();
  for (const m of moves) {
    const k = `${m.deliveryOrderId}::${m.itemCode}`;
    const t = m.movementType.toUpperCase();
    const q = Math.abs(Number(m.qty));
    net.set(k, (net.get(k) ?? 0) + (t === 'OUT' ? q : t === 'IN' ? -q : 0));
  }
  const out = new Map<string, number>();
  for (const l of lines) {
    const k = `${l.deliveryOrderId}::${l.itemCode}`;
    const left = Math.max(0, net.get(k) ?? 0);
    const take = Math.min(left, Math.max(0, l.qty));
    if (take <= 0) continue;
    net.set(k, left - take);
    out.set(l.soItemId, (out.get(l.soItemId) ?? 0) + take);
  }
  return out;
}

export type LoanTakenRead = { ok: true; taken: Map<string, number> } | { ok: false; reason: string };

/** Reads for loanTakenByOtherDos. `excludeDoId` is the delivery order being shipped. */
export async function loadLoanTakenByOtherDos(
  sb: Sb, soItemIds: readonly string[], loanWarehouseIds: readonly string[], excludeDoId: string | null,
): Promise<LoanTakenRead> {
  if (soItemIds.length === 0 || loanWarehouseIds.length === 0) return { ok: true, taken: new Map() };
  const fail = (what: string, message: string): LoanTakenRead => ({
    ok: false, reason: `Could not read which units are on loan to the customer (${what}: ${message}), so no stock was moved. Try again.`,
  });
  const lines = await chunkIn<{ id: string; delivery_order_id: string; so_item_id: string; item_code: string; qty: number | null }>(
    [...new Set(soItemIds)], (batch, from, to) => sb.from('delivery_order_items')
      .select('id, delivery_order_id, so_item_id, item_code, qty').in('so_item_id', batch).order('id').range(from, to));
  if (lines.error) return fail('other delivery order lines', lines.error.message);
  const others = lines.data.filter((l) => l.delivery_order_id !== excludeDoId);
  const doIds = [...new Set(others.map((l) => l.delivery_order_id))];
  if (doIds.length === 0) return { ok: true, taken: new Map() };
  const moves = await chunkIn<{ source_doc_id: string; item_code: string; movement_type: string; qty: number }>(doIds, (batch, from, to) =>
    sb.from('inventory_movements').select('source_doc_id, item_code, movement_type, qty')
      .eq('source_doc_type', 'DO').in('source_doc_id', batch).in('warehouse_id', [...loanWarehouseIds]).order('id').range(from, to));
  if (moves.error) return fail('loan movements of other delivery orders', moves.error.message);
  return {
    ok: true,
    taken: loanTakenByOtherDos(
      others.map((l) => ({ deliveryOrderId: l.delivery_order_id, soItemId: l.so_item_id, itemCode: l.item_code, qty: Number(l.qty ?? 0) })),
      moves.data.map((m) => ({ deliveryOrderId: m.source_doc_id, itemCode: m.item_code, movementType: m.movement_type, qty: Number(m.qty) })),
    ),
  };
}

export type DoLineLeg = { warehouseId: string; qty: number; fromLoan: boolean };

/**
 * PURE. Owner 2026-12-08 (partly lent SO line): the units still on loan leave
 * from ON LOAN, the rest from the line's own warehouse. Lines of this DO share
 * what is left on loan in line order. A line with no loan, or no qty, has one leg.
 */
export function splitDoLineLegs(
  lines: ReadonlyArray<{ id: string; soItemId: string | null; qty: number; ownWarehouseId: string | null }>,
  exits: ReadonlyMap<string, LoanExit>,
  takenByOtherDos: ReadonlyMap<string, number>,
): Map<string, DoLineLeg[]> {
  const left = new Map<string, number>();
  for (const [so, e] of exits) left.set(so, Math.max(0, e.lentQty - (takenByOtherDos.get(so) ?? 0)));
  const out = new Map<string, DoLineLeg[]>();
  for (const l of lines) {
    const exit = l.soItemId ? exits.get(l.soItemId) : undefined;
    const qty = Math.max(0, l.qty);
    const fromLoan = exit && l.soItemId ? Math.min(qty, left.get(l.soItemId) ?? 0) : 0;
    if (exit && l.soItemId) left.set(l.soItemId, (left.get(l.soItemId) ?? 0) - fromLoan);
    const legs: DoLineLeg[] = [];
    if (exit && fromLoan > 0) legs.push({ warehouseId: exit.warehouseId, qty: fromLoan, fromLoan: true });
    if (qty - fromLoan > 0 && l.ownWarehouseId) legs.push({ warehouseId: l.ownWarehouseId, qty: qty - fromLoan, fromLoan: false });
    out.set(l.id, legs);
  }
  return out;
}

/** Has any of these SO lines already shipped on a Delivery Order? A loaner
 *  link decides which warehouse that DO took the goods from, so it may not
 *  move once the goods are gone. */
export async function soLinesAlreadyShipped(
  sb: Sb, companyId: number, soItemIds: readonly string[], stockOutStates: readonly string[],
): Promise<{ ok: true; shipped: boolean } | { ok: false; reason: string }> {
  if (soItemIds.length === 0) return { ok: true, shipped: false };
  const { data: lines, error } = await scopeToCompanyId(sb.from('delivery_order_items')
    .select('delivery_order_id').in('so_item_id', [...soItemIds]), companyId);
  if (error) return { ok: false, reason: `the deliveries of this Sales Order line could not be read: ${error.message ?? String(error)}` };
  const doIds = [...new Set(((lines ?? []) as Array<{ delivery_order_id: string }>).map((l) => l.delivery_order_id))];
  if (doIds.length === 0) return { ok: true, shipped: false };
  const { count, error: dErr } = await scopeToCompanyId(sb.from('delivery_orders').select('id', { head: true, count: 'exact' })
    .in('id', doIds).in('status', [...stockOutStates]), companyId);
  if (dErr) return { ok: false, reason: `the deliveries of this Sales Order line could not be read: ${dErr.message ?? String(dErr)}` };
  return { ok: true, shipped: (count ?? 0) > 0 };
}

export type OnLoanRow = {
  noteId: string | null;
  noteNo: string | null;
  noteDate: string | null;
  debtorCode: string | null;
  debtorName: string | null;
  itemCode: string;
  variantKey: string;
  description: string | null;
  qtyOnLoan: number;
  since: string | null;
  soDocNos: string[];
  valueSen: number;
};

/**
 * PURE. The goods on loan right now, one row per Consignment Note and item:
 * the ON LOAN lots still holding units, traced to the note whose movement
 * created them.
 */
export function buildOnLoanRows(
  lots: ReadonlyArray<{ movement_id: string | null; item_code: string; variant_key: string | null; qty_remaining: number; unit_cost_sen: number | null; received_at: string | null }>,
  moves: ReadonlyMap<string, { source_doc_id: string | null; product_name: string | null }>,
  heads: ReadonlyMap<string, { do_number: string | null; do_date: string | null; debtor_code: string | null; debtor_name: string | null }>,
  soDocsByNoteItem: ReadonlyMap<string, readonly string[]>,
): OnLoanRow[] {
  const rows = new Map<string, OnLoanRow>();
  for (const l of lots) {
    const qty = Number(l.qty_remaining ?? 0);
    if (qty <= 0) continue;
    const mv = l.movement_id ? moves.get(l.movement_id) : undefined;
    const noteId = mv?.source_doc_id && heads.has(mv.source_doc_id) ? mv.source_doc_id : null;
    const head = noteId ? heads.get(noteId) : undefined;
    const vk = l.variant_key ?? '';
    const k = `${noteId ?? ''}::${l.item_code}::${vk}`;
    let r = rows.get(k);
    if (!r) {
      r = {
        noteId, noteNo: head?.do_number ?? null, noteDate: head?.do_date ?? null,
        debtorCode: head?.debtor_code ?? null, debtorName: head?.debtor_name ?? null,
        itemCode: l.item_code, variantKey: vk, description: mv?.product_name ?? null,
        qtyOnLoan: 0, since: null, soDocNos: [...(soDocsByNoteItem.get(`${noteId ?? ''}::${l.item_code}`) ?? [])], valueSen: 0,
      };
      rows.set(k, r);
    }
    r.qtyOnLoan += qty;
    r.valueSen += qty * Number(l.unit_cost_sen ?? 0);
    if (l.received_at && (!r.since || l.received_at < r.since)) r.since = l.received_at;
  }
  return [...rows.values()].sort((a, b) => (a.noteNo ?? '~').localeCompare(b.noteNo ?? '~') || a.itemCode.localeCompare(b.itemCode));
}

/** The ON LOAN view for one company, optionally one note. */
export async function loadOnLoan(
  sb: Sb, companyId: number, noteId: string | null,
): Promise<{ ok: true; enabled: boolean; rows: OnLoanRow[] } | { ok: false; reason: string }> {
  const loan = await loanWarehouseId(sb, companyId);
  if (!loan.ok) return loan;
  if (!loan.id) return { ok: true, enabled: false, rows: [] };
  const loanWh = loan.id;
  type Lot = { movement_id: string | null; item_code: string; variant_key: string | null; qty_remaining: number; unit_cost_sen: number | null; received_at: string | null };
  const { data: lotData, error: lotErr } = await scopeToCompanyId(sb.from('inventory_lots')
    .select('id, movement_id, item_code, variant_key, qty_remaining, unit_cost_sen, received_at')
    .eq('warehouse_id', loanWh).gt('qty_remaining', 0), companyId).order('id').limit(5000);
  if (lotErr) return { ok: false, reason: `the ON LOAN stock could not be read: ${lotErr.message ?? String(lotErr)}` };
  const lots = (lotData ?? []) as Lot[];
  const movIds = [...new Set(lots.map((l) => l.movement_id).filter((x): x is string => !!x))];
  const mv = await chunkIn<{ id: string; source_doc_id: string | null; product_name: string | null }>(movIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('inventory_movements').select('id, source_doc_id, product_name').in('id', batch), companyId).order('id').range(from, to));
  if (mv.error) return { ok: false, reason: `the ON LOAN movements could not be read: ${mv.error.message}` };
  const moves = new Map(mv.data.map((m) => [m.id, m]));
  const docIds = [...new Set(mv.data.map((m) => m.source_doc_id).filter((x): x is string => !!x))];
  const hd = await chunkIn<{ id: string; do_number: string | null; do_date: string | null; debtor_code: string | null; debtor_name: string | null }>(docIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('consignment_delivery_orders').select('id, do_number, do_date, debtor_code, debtor_name').in('id', batch), companyId).order('id').range(from, to));
  if (hd.error) return { ok: false, reason: `the Consignment Notes could not be read: ${hd.error.message}` };
  const heads = new Map(hd.data.map((h) => [h.id, h]));
  const noteIds = [...heads.keys()];
  const ln = await chunkIn<{ consignment_delivery_order_id: string; item_code: string; so_item_id: string | null }>(noteIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('consignment_delivery_order_items').select('consignment_delivery_order_id, item_code, so_item_id').in('consignment_delivery_order_id', batch), companyId).order('id').range(from, to));
  if (ln.error) return { ok: false, reason: `the Consignment Note lines could not be read: ${ln.error.message}` };
  const soIds = [...new Set(ln.data.map((l) => l.so_item_id).filter((x): x is string => !!x))];
  const so = await chunkIn<{ id: string; doc_no: string }>(soIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no').in('id', batch), companyId).order('id').range(from, to));
  if (so.error) return { ok: false, reason: `the linked Sales Orders could not be read: ${so.error.message}` };
  const soDoc = new Map(so.data.map((s) => [s.id, s.doc_no]));
  const soDocsByNoteItem = new Map<string, string[]>();
  for (const l of ln.data) {
    const doc = l.so_item_id ? soDoc.get(l.so_item_id) : undefined;
    if (!doc) continue;
    const k = `${l.consignment_delivery_order_id}::${l.item_code}`;
    const cur = soDocsByNoteItem.get(k) ?? [];
    if (!cur.includes(doc)) cur.push(doc);
    soDocsByNoteItem.set(k, cur);
  }
  const rows = buildOnLoanRows(lots, moves, heads, soDocsByNoteItem);
  return { ok: true, enabled: true, rows: noteId ? rows.filter((r) => r.noteId === noteId) : rows };
}
