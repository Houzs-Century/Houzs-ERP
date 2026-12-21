import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { canViewAllSales, hasHouzsPerm, isSalesCaller } from '../lib/houzs-perms';
import { applySoScope, resolveSalesScopeIds, soDocOutOfScope } from '../lib/salesScope';
import { ORDER_COSTS_FILL_PERM, ORDER_COSTS_FINANCE_PERM } from '../../services/orderCostAccess';
import { requireActiveCompanyId, scopeToCompanyId } from '../lib/companyScope';
import { linkedPoLinesOfSoLines, type LinkedPoLine } from '../lib/linked-doc-spec';
import { chunkIn, inList, paginateAll, UUID_CHUNK } from '../lib/paginate-all';
import { runScmPgCommand } from '../lib/pg-supabase-transaction';
import { recordSoAudit } from '../lib/so-audit';
import { isCostPctBp, loadProductCostPctBp, pctLineCostSen, productCostPctBp, typedCostSenOf, type CostPctProduct } from '../lib/so-line-cost-pct';
import { SO_NOT_AN_ORDER } from '../shared/so-deliverable-states';
import { loadMasterSofaComboCostsOf } from '../lib/pos-sofa-combos';
import { buildOrderCosts, comboSetPieceIds, orderCostPartOf, type OcCostedLine, type OcLine, type OcOrder, type OcPoLine, type OrderCostMark, type OrderCostProduct, type OrderCostsReport } from '../../acc/order-costs';
import { recomputeTotals } from './mfg-sales-orders';
import { fairOrderDetail } from './reports';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Db = Variables['supabase'];
type Tx = Parameters<Parameters<typeof runScmPgCommand>[1]>[0];

const LINE = 'id, doc_no, item_code, item_group, description, remark, qty, total_sen, line_cost_sen, cost_pct_bp, cost_typed_sen, no_cost_marked_at, no_cost_marked_by_name';
const NO_COST = 'line_cost_sen.eq.0,line_cost_sen.is.null,cost_typed_sen.not.is.null';
const MAX_COST_SEN = 2_147_483_647;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

class DbFailed extends Error {}
const rowsOf = <T>(what: string, r: { data: T[] | null; error: { message: string } | null }): T[] => {
  if (r.error) throw new DbFailed(`${what}: ${r.error.message}`);
  return r.data ?? [];
};

async function loadPoLines(sb: Db, companyId: number, soItemIds: string[]): Promise<OcPoLine[]> {
  const linked: LinkedPoLine[] = [];
  for (let i = 0; i < soItemIds.length; i += UUID_CHUNK) {
    const got = await linkedPoLinesOfSoLines(sb, companyId, soItemIds.slice(i, i + UUID_CHUNK));
    if (!got.ok) throw new DbFailed(got.reason);
    linked.push(...got.lines);
  }
  if (linked.length === 0) return [];
  const items = rowsOf('purchase_order_items', await chunkIn<{ id: string; qty: number | null; line_total_sen: number | null }>(
    [...new Set(linked.map((l) => l.poItemId))],
    (batch, f, t) => scopeToCompanyId(sb.from('purchase_order_items').select('id, qty, line_total_sen'), companyId).in('id', batch).order('id').range(f, t),
  ));
  const pos = rowsOf('purchase_orders', await chunkIn<{ id: string; po_date: string | null; currency: string | null }>(
    [...new Set(linked.map((l) => l.poId))],
    (batch, f, t) => scopeToCompanyId(sb.from('purchase_orders').select('id, po_date, currency'), companyId).in('id', batch).order('id').range(f, t),
  ));
  const itemOf = new Map(items.map((x) => [x.id, x]));
  const poOf = new Map(pos.map((x) => [x.id, x]));
  return linked.map((l) => ({
    soItemId: l.soItemId, poNumber: l.poNumber, poDate: String(poOf.get(l.poId)?.po_date ?? '').slice(0, 10), currency: String(poOf.get(l.poId)?.currency ?? 'MYR'),
    qty: Number(itemOf.get(l.poItemId)?.qty) || 0, lineTotalSen: Number(itemOf.get(l.poItemId)?.line_total_sen) || 0,
  }));
}

async function loadCategories(sb: Db, companyId: number, codes: string[]): Promise<Map<string, string | null>> {
  const got = rowsOf('mfg_products', await chunkIn<{ code: string; category: string | null }>(
    [...new Set(codes.filter(Boolean))],
    (batch, f, t) => scopeToCompanyId(sb.from('mfg_products').select('code, category'), companyId).filter('code', 'in', inList(batch)).order('code').range(f, t),
  ));
  return new Map(got.map((p) => [p.code, p.category]));
}

/** One company's order lines in the page's three parts (owner 2026-12-16 / 2026-12-17), dated `from` to `to`
 *  (either end open): the lines of the products that cost a %, and the lines that carry no cost or one typed here. */
async function loadComboPieces(sb: Db, companyId: number, orders: readonly OcOrder[], live: readonly OcLine[]): Promise<Set<string>> {
  const sofa = live.filter((l) => l.cost_pct_bp == null && String(l.item_group ?? '').toLowerCase() === 'sofa');
  if (sofa.length === 0) return new Set();
  const combos = await loadMasterSofaComboCostsOf(sb, companyId);
  if (combos.error) throw new DbFailed(combos.error);
  const costed = rowsOf('mfg_sales_order_items', await chunkIn<OcCostedLine>([...new Set(sofa.map((l) => l.doc_no))], (batch, f, t) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no, item_code, line_cost_sen'), companyId)
      .eq('cancelled', false).in('doc_no', batch).gt('line_cost_sen', 0).order('id').range(f, t)));
  return comboSetPieceIds({ orders, lines: sofa, costed, combos: combos.rows });
}

export async function loadOrderCosts(
  sb: Db, companyId: number, range: { from: string | null; to: string | null }, scopeIds: string[] | null,
): Promise<OrderCostsReport> {
  const onPct = rowsOf('mfg_products', await paginateAll<CostPctProduct & { code: string; name: string | null }>((f, t) =>
    scopeToCompanyId(sb.from('mfg_products').select('code, name, category, cost_pct_bp, base_price_sen, price1_sen, cost_price_sen'), companyId)
      .not('cost_pct_bp', 'is', null).order('code').range(f, t)));
  const products = onPct.flatMap((p): OrderCostProduct[] => {
    const pctBp = productCostPctBp(p);
    return pctBp == null ? [] : [{ code: p.code, name: (p.name ?? '').trim() || p.code, pctBp }];
  });
  const lines = () => scopeToCompanyId(sb.from('mfg_sales_order_items').select(LINE), companyId).eq('cancelled', false);
  const ownPct = rowsOf('mfg_sales_order_items', await paginateAll<OcLine>((f, t) => lines().not('cost_pct_bp', 'is', null).order('id').range(f, t)));
  const held = rowsOf('mfg_sales_order_items', await chunkIn<OcLine>(
    products.map((p) => p.code), (batch, f, t) => lines().is('cost_pct_bp', null).filter('item_code', 'in', inList(batch)).order('id').range(f, t),
  ));
  const noCost = rowsOf('mfg_sales_order_items', await paginateAll<OcLine>((f, t) => lines().is('cost_pct_bp', null).or(NO_COST).order('id').range(f, t)));
  const all = [...new Map([...ownPct, ...held, ...noCost].map((l) => [l.id, l])).values()];
  const orders = rowsOf('mfg_sales_orders', await chunkIn<OcOrder>([...new Set(all.map((l) => l.doc_no))], (batch, f, t) => {
    let q = scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, so_date, status'), companyId).in('doc_no', batch);
    if (range.from) q = q.gte('so_date', range.from);
    if (range.to) q = q.lte('so_date', range.to);
    return applySoScope(q, scopeIds).order('doc_no').range(f, t);
  }));
  const shown = new Set(orders.filter((o) => !SO_NOT_AN_ORDER.has(String(o.status))).map((o) => o.doc_no));
  const live = all.filter((l) => shown.has(l.doc_no));
  const categories = await loadCategories(sb, companyId, live.filter((l) => l.cost_pct_bp == null).map((l) => String(l.item_code ?? '')));
  const comboPieces = await loadComboPieces(sb, companyId, orders, live);
  const draft = buildOrderCosts({ products, orders, lines: live, poLines: [], categories, comboPieces });
  const listed = new Set(draft.rows.map((r) => r.itemId));
  return buildOrderCosts({ products, orders, lines: live, poLines: await loadPoLines(sb, companyId, [...listed]), categories, comboPieces });
}

const dayOf = (v: string | undefined): string | null | undefined => (!v ? null : DAY_RE.test(v) ? v : undefined);

const canOpen = (c: Ctx): boolean => hasHouzsPerm(c, ORDER_COSTS_FINANCE_PERM) || hasHouzsPerm(c, ORDER_COSTS_FILL_PERM);
const canMark = (c: Ctx): boolean => hasHouzsPerm(c, ORDER_COSTS_FINANCE_PERM);
/** Finance, purchasing and a sales director see every order; a salesperson only the orders Sales Orders shows them
 *  (owner 2026-12-18: salespeople may fill, for now). */
const seesEveryOrder = (c: Ctx): boolean => canMark(c) || canViewAllSales(c) || !isSalesCaller(c);

async function orderOutOfScope(c: Ctx, companyId: number, docNo: string): Promise<boolean> {
  if (seesEveryOrder(c)) return false;
  const sb = c.get('supabase');
  const got = await scopeToCompanyId(sb.from('mfg_sales_orders').select('salesperson_id, access_staff_ids, open_to_all'), companyId)
    .eq('doc_no', docNo).maybeSingle();
  if (got.error) throw new DbFailed(got.error.message);
  const d = got.data as { salesperson_id: string | null; access_staff_ids: string[] | null; open_to_all: boolean | null } | null;
  if (!d) return true;
  return soDocOutOfScope(sb, c.env, c.get('houzsUser')?.id, false, { salespersonId: d.salesperson_id, accessStaffIds: d.access_staff_ids, openToAll: d.open_to_all });
}

async function lineOutOfScope(c: Ctx, companyId: number, itemId: string): Promise<boolean> {
  if (seesEveryOrder(c)) return false;
  const got = await scopeToCompanyId(c.get('supabase').from('mfg_sales_order_items').select('doc_no'), companyId).eq('id', itemId).maybeSingle();
  if (got.error) throw new DbFailed(got.error.message);
  const docNo = (got.data as { doc_no: string } | null)?.doc_no;
  return !docNo || orderOutOfScope(c, companyId, docNo);
}

const failedRead = (c: Ctx, e: unknown): Response => {
  if (e instanceof DbFailed) return c.json({ error: 'load_failed', reason: e.message }, 500);
  throw e;
};
const NOT_YOURS = { error: 'not_found', message: 'That order is not one of yours.' };

/** GET /order-costs?from=&to= — the Order costs page (owner 2026-12-16), in Procurement since 2026-12-18. */
export const orderCostsHandler = async (c: Ctx): Promise<Response> => {
  if (!canOpen(c)) return c.json({ error: "You don't have permission to see order costs." }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const from = dayOf(c.req.query('from'));
  const to = dayOf(c.req.query('to'));
  if (from === undefined || to === undefined) return c.json({ error: 'bad_dates', message: 'Which dates? From and To as YYYY-MM-DD.' }, 400);
  try {
    const sb = c.get('supabase');
    const scopeIds = seesEveryOrder(c) ? null : await resolveSalesScopeIds(sb, c.env, c.get('houzsUser')?.id, false);
    return c.json({ ...await loadOrderCosts(sb, co.companyId, { from, to }, scopeIds), canMark: canMark(c) });
  } catch (e) {
    return failedRead(c, e);
  }
};

type SavedLine = {
  doc_no: string; item_code: string | null; item_group: string | null; total_sen: number | null; line_cost_sen: number | null;
  cancelled: boolean | null; cost_pct_bp: number | null; cost_typed_sen: number | null; no_cost_marked_at: string | null;
};
const SAVED = 'doc_no, item_code, item_group, total_sen, line_cost_sen, cancelled, cost_pct_bp, cost_typed_sen, no_cost_marked_at';

const actorOf = (c: Ctx): { id: string | null; name: string | null } => {
  const user = c.get('user') as { id?: string; user_metadata?: { name?: string } } | undefined;
  return { id: user?.id ?? null, name: user?.user_metadata?.name ?? null };
};

async function readSavedLine(tx: Tx, companyId: number, itemId: string): Promise<SavedLine | null> {
  const got = await scopeToCompanyId(tx.from('mfg_sales_order_items').select(SAVED), companyId).eq('id', itemId).maybeSingle();
  if (got.error) throw new DbFailed(got.error.message);
  return got.data as SavedLine | null;
}

async function lockOrderThenReadLiveLine(c: Ctx, tx: Tx, companyId: number, itemId: string): Promise<
  { ok: true; docNo: string; status: string; localTotalSen: number | null; line: SavedLine } | { ok: false; refusal: Response }
> {
  const at = await readSavedLine(tx, companyId, itemId);
  if (!at) return { ok: false, refusal: c.json({ error: 'not_found', message: 'That order line is not in the company you are working in.' }, 404) };
  const head = await scopeToCompanyId(tx.from('mfg_sales_orders').update({ updated_at: new Date().toISOString() }), companyId)
    .eq('doc_no', at.doc_no).select('status, local_total_sen');
  if (head.error) throw new DbFailed(head.error.message);
  const before = (head.data as Array<{ status: string; local_total_sen: number | null }> | null)?.[0] ?? null;
  const line = await readSavedLine(tx, companyId, itemId);
  if (!line || line.cancelled || !before || SO_NOT_AN_ORDER.has(before.status)) {
    return { ok: false, refusal: c.json({ error: 'not_a_live_order', message: `${at.doc_no} is cancelled or still a draft, so it takes no cost.` }, 409) };
  }
  return { ok: true, docNo: at.doc_no, status: before.status, localTotalSen: before.local_total_sen, line };
}

async function isNoCostLine(tx: Tx, companyId: number, line: SavedLine): Promise<boolean> {
  const code = String(line.item_code ?? '');
  const product = code ? await scopeToCompanyId(tx.from('mfg_products').select('category'), companyId).eq('code', code).maybeSingle() : { data: null, error: null };
  if (product.error) throw new DbFailed(product.error.message);
  const category = (product.data as { category: string | null } | null)?.category ?? null;
  return orderCostPartOf({ ...line, id: '', description: null, remark: null, qty: null, no_cost_marked_at: null, no_cost_marked_by_name: null }, null, category) !== null;
}

/** Finance's own cost for one order line, or null for its own rule again, all or nothing. A line on a % (owner
 *  2026-12-16: 「打了就用你的数…清空就回到 55%」) goes back to its %; a line that had no cost (owner 2026-12-17) goes
 *  back to none, and typing one takes back a No cost needed mark. recomputeTotals re-sums the whole order and only
 *  logs a read that failed, so the result is read back: the line costs what it should, the order's cost is the sum
 *  of its lines, and what the customer owes has not moved. Anything else rolls the save back. */
export async function saveOrderCost(c: Ctx, tx: Tx, companyId: number, itemId: string, costSen: number | null): Promise<Response> {
  const locked = await lockOrderThenReadLiveLine(c, tx, companyId, itemId);
  if (!locked.ok) return locked.refusal;
  const { docNo, line } = locked;
  const code = String(line.item_code ?? '');
  const pctBp = isCostPctBp(line.cost_pct_bp) ? line.cost_pct_bp : await loadProductCostPctBp(tx, code, companyId);
  if (pctBp == null && !(await isNoCostLine(tx, companyId, line))) {
    return c.json({ error: 'no_cost_pct', message: `${code || 'This product'} takes its cost from Product Maintenance, so its cost is set there.` }, 409);
  }
  const unmark = costSen !== null && line.no_cost_marked_at ? { no_cost_marked_at: null, no_cost_marked_by: null, no_cost_marked_by_name: null } : {};
  const totalSen = Number(line.total_sen) || 0;
  const write = pctBp != null
    ? { cost_typed_sen: costSen, cost_pct_bp: pctBp }
    : costSen === null ? { cost_typed_sen: null, unit_cost_sen: 0, line_cost_sen: 0, line_margin_sen: totalSen } : { cost_typed_sen: costSen, ...unmark };
  const { error: writeErr } = await scopeToCompanyId(tx.from('mfg_sales_order_items').update(write), companyId).eq('id', itemId);
  if (writeErr) throw new DbFailed(writeErr.message);
  await recomputeTotals(tx, docNo, c);

  const now = await readSavedLine(tx, companyId, itemId);
  const live = await scopeToCompanyId(tx.from('mfg_sales_order_items').select('line_cost_sen'), companyId).eq('doc_no', docNo).eq('cancelled', false);
  const total = await scopeToCompanyId(tx.from('mfg_sales_orders').select('total_cost_sen, local_total_sen'), companyId).eq('doc_no', docNo).maybeSingle();
  if (live.error || total.error) throw new DbFailed((live.error ?? total.error)!.message);
  const after = total.data as { total_cost_sen: number | null; local_total_sen: number | null } | null;
  const want = pctBp != null ? pctLineCostSen(costSen, Number(now?.total_sen) || 0, pctBp) : costSen ?? 0;
  const sum = (live.data as Array<{ line_cost_sen: number | null }>).reduce((a, l) => a + (Number(l.line_cost_sen) || 0), 0);
  if (Number(now?.line_cost_sen) !== want || Number(after?.total_cost_sen) !== sum || Number(after?.local_total_sen) !== Number(locked.localTotalSen)) {
    return c.json({ error: 'order_not_added_up', message: `${docNo} does not add up from its lines, so the cost was not saved.` }, 409);
  }
  const back = pctBp != null ? 'Order costs: back to the cost %' : 'Order costs: typed cost cleared';
  if (Number(line.line_cost_sen) !== want || typedCostSenOf(line.cost_typed_sen) !== costSen) {
    const actor = actorOf(c);
    await recordSoAudit(tx as unknown as Db, {
      docNo, action: 'UPDATE_LINE', actorId: actor.id, actorName: actor.name, statusSnapshot: locked.status,
      fieldChanges: [
        { field: 'itemCode', to: code }, { field: 'lineCostSen', from: line.line_cost_sen, to: want },
        ...(Object.keys(unmark).length > 0 ? [{ field: 'noCostNeeded', from: 'Yes', to: 'No' }] : []),
      ],
      note: costSen == null ? back : 'Order costs: cost typed by Finance',
    });
  }
  const source = costSen != null ? 'typed' : pctBp != null ? 'pct' : 'none';
  return c.json({ ok: true, itemId, costSen: want, pctBp, source, marked: null });
}

/** Marks one line with no cost "No cost needed" (owner 2026-12-17: free of charge or another reason), or takes the
 *  mark back. Who and when are kept on the line and written in the order's history. Only a line in the page's
 *  Sold, no cost or Free, no cost parts with no cost typed takes one; a mark moves no money. */
export async function markNoCost(c: Ctx, tx: Tx, companyId: number, itemId: string, marked: boolean): Promise<Response> {
  const locked = await lockOrderThenReadLiveLine(c, tx, companyId, itemId);
  if (!locked.ok) return locked.refusal;
  const { docNo, line } = locked;
  const code = String(line.item_code ?? '');
  const pctBp = isCostPctBp(line.cost_pct_bp) ? line.cost_pct_bp : await loadProductCostPctBp(tx, code, companyId);
  if (pctBp != null || !(await isNoCostLine(tx, companyId, line))) {
    return c.json({ error: 'has_cost_rule', message: `${code || 'This product'} has a cost rule, so it is not marked.` }, 409);
  }
  if (marked && typedCostSenOf(line.cost_typed_sen) != null) {
    return c.json({ error: 'cost_typed', message: `${docNo}: a cost is typed on this line. Clear it first.` }, 409);
  }
  const actor = actorOf(c);
  const was = line.no_cost_marked_at != null;
  const mark: OrderCostMark | null = marked ? { at: new Date().toISOString(), by: actor.name } : null;
  if (was !== marked) {
    const { error } = await scopeToCompanyId(tx.from('mfg_sales_order_items').update({
      no_cost_marked_at: mark?.at ?? null, no_cost_marked_by: marked ? actor.id : null, no_cost_marked_by_name: mark?.by ?? null,
    }), companyId).eq('id', itemId);
    if (error) throw new DbFailed(error.message);
    await recordSoAudit(tx as unknown as Db, {
      docNo, action: 'UPDATE_LINE', actorId: actor.id, actorName: actor.name, statusSnapshot: locked.status,
      fieldChanges: [{ field: 'itemCode', to: code }, { field: 'noCostNeeded', from: was ? 'Yes' : 'No', to: marked ? 'Yes' : 'No' }],
      note: marked ? 'Order costs: no cost needed' : 'Order costs: no cost needed taken back',
    });
  }
  const now = await readSavedLine(tx, companyId, itemId);
  if ((now?.no_cost_marked_at != null) !== marked) {
    return c.json({ error: 'not_marked', message: `${docNo}: the mark did not save.` }, 409);
  }
  return c.json({ ok: true, itemId, marked: marked ? { at: now!.no_cost_marked_at!, by: mark?.by ?? null } : null });
}

const guarded = async (c: Ctx, verb: string, allowed: boolean): Promise<{ ok: true; companyId: number; itemId: string } | { ok: false; refusal: Response }> => {
  if (!allowed) return { ok: false, refusal: c.json({ error: `You don't have permission to ${verb}.` }, 403) };
  const co = requireActiveCompanyId(c);
  if (!co.ok) return { ok: false, refusal: c.json(co.refusal, 409) };
  const itemId = c.req.param('itemId') ?? '';
  if (!UUID_RE.test(itemId)) return { ok: false, refusal: c.json({ error: 'not_found', message: 'Which order line?' }, 404) };
  try {
    if (await lineOutOfScope(c, co.companyId, itemId)) return { ok: false, refusal: c.json(NOT_YOURS, 404) };
  } catch (e) {
    return { ok: false, refusal: failedRead(c, e) };
  }
  return { ok: true, companyId: co.companyId, itemId };
};

/** PUT /order-costs/:itemId/no-cost { marked: boolean } — Finance only. */
export const orderCostMarkHandler = async (c: Ctx): Promise<Response> => {
  const g = await guarded(c, 'mark order lines', canMark(c));
  if (!g.ok) return g.refusal;
  let body: { marked?: unknown } | null;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  if (typeof body?.marked !== 'boolean') return c.json({ error: 'bad_mark', message: 'Mark it or take the mark back: marked true or false.' }, 400);
  const marked = body.marked;
  return runScmPgCommand(c, (tx) => markNoCost(c, tx, g.companyId, g.itemId, marked));
};

/** GET /order-costs/orders/:docNo — the order beside the page, as the Sales report shows it
 *  (owner 2026-12-17), for whoever may open Order costs and see that order. */
export const orderCostOrderHandler = async (c: Ctx): Promise<Response> => {
  if (!canOpen(c)) return c.json({ error: "You don't have permission to see order costs." }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const docNo = c.req.param('docNo') ?? '';
  try {
    if (await orderOutOfScope(c, co.companyId, docNo)) return c.json(NOT_YOURS, 404);
  } catch (e) {
    return failedRead(c, e);
  }
  return fairOrderDetail(c, docNo);
};

/** PUT /order-costs/:itemId { costSen: number | null } */
export const orderCostSaveHandler = async (c: Ctx): Promise<Response> => {
  const g = await guarded(c, 'change order costs', canOpen(c));
  if (!g.ok) return g.refusal;
  let body: { costSen?: unknown } | null;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const typed = body?.costSen;
  const costSen = typed === null ? null : typedCostSenOf(typed);
  if (typed !== null && (costSen == null || costSen > MAX_COST_SEN)) {
    return c.json({ error: 'bad_cost', message: 'Enter a cost of 0 or more, or leave it empty to clear it.' }, 400);
  }
  return runScmPgCommand(c, (tx) => saveOrderCost(c, tx, g.companyId, g.itemId, costSen));
};
