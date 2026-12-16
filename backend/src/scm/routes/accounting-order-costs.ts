import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId, scopeToCompanyId } from '../lib/companyScope';
import { linkedPoLinesOfSoLines, type LinkedPoLine } from '../lib/linked-doc-spec';
import { chunkIn, inList, paginateAll, UUID_CHUNK } from '../lib/paginate-all';
import { runScmPgCommand } from '../lib/pg-supabase-transaction';
import { recordSoAudit } from '../lib/so-audit';
import { isCostPctBp, loadProductCostPctBp, pctLineCostSen, productCostPctBp, typedCostSenOf, type CostPctProduct } from '../lib/so-line-cost-pct';
import { SO_NOT_AN_ORDER } from '../shared/so-deliverable-states';
import { buildOrderCosts, type OcLine, type OcOrder, type OcPoLine, type OrderCostProduct, type OrderCostsReport } from '../../acc/order-costs';
import { recomputeTotals } from './mfg-sales-orders';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Db = Variables['supabase'];
type Tx = Parameters<Parameters<typeof runScmPgCommand>[1]>[0];

const PERM = 'scm.payment_voucher.post';
const LINE = 'id, doc_no, item_code, description, remark, qty, total_sen, line_cost_sen, cost_pct_bp, cost_typed_sen';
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

/** One company's order lines of the products that cost a %, dated `from` to `to` (either end open). */
export async function loadOrderCosts(sb: Db, companyId: number, range: { from: string | null; to: string | null }): Promise<OrderCostsReport> {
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
  const all = [...ownPct, ...held];
  const orders = rowsOf('mfg_sales_orders', await chunkIn<OcOrder>([...new Set(all.map((l) => l.doc_no))], (batch, f, t) => {
    let q = scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, so_date, status'), companyId).in('doc_no', batch);
    if (range.from) q = q.gte('so_date', range.from);
    if (range.to) q = q.lte('so_date', range.to);
    return q.order('doc_no').range(f, t);
  }));
  const shown = new Set(orders.filter((o) => !SO_NOT_AN_ORDER.has(String(o.status))).map((o) => o.doc_no));
  const kept = all.filter((l) => shown.has(l.doc_no));
  return buildOrderCosts({ products, orders, lines: kept, poLines: await loadPoLines(sb, companyId, kept.map((l) => l.id)) });
}

const dayOf = (v: string | undefined): string | null | undefined => (!v ? null : DAY_RE.test(v) ? v : undefined);

/** GET /accounting/order-costs?from=&to= — the Order costs page (owner 2026-12-16). */
export const orderCostsHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, PERM)) return c.json({ error: "You don't have permission to see order costs." }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const from = dayOf(c.req.query('from'));
  const to = dayOf(c.req.query('to'));
  if (from === undefined || to === undefined) return c.json({ error: 'bad_dates', message: 'Which dates? From and To as YYYY-MM-DD.' }, 400);
  try {
    return c.json(await loadOrderCosts(c.get('supabase'), co.companyId, { from, to }));
  } catch (e) {
    if (e instanceof DbFailed) return c.json({ error: 'load_failed', reason: e.message }, 500);
    throw e;
  }
};

type SavedLine = {
  item_code: string | null; total_sen: number | null; line_cost_sen: number | null; cancelled: boolean | null;
  cost_pct_bp: number | null; cost_typed_sen: number | null;
};

/** Finance's own cost for one order line, or null for its % again (owner 2026-12-16: 「打了就用你的数…清空就回到 55%」),
 *  all or nothing. The order's row is written before the line is read, so an order edit already writing that row
 *  finishes first and is added up here. recomputeTotals re-sums the whole order and only logs a read that failed, so
 *  the result is read back: the line costs what it should, the order's cost is the sum of its lines, and what the
 *  customer owes has not moved. Anything else rolls the save back. */
export async function saveOrderCost(c: Ctx, tx: Tx, companyId: number, itemId: string, costSen: number | null): Promise<Response> {
  const at = await scopeToCompanyId(tx.from('mfg_sales_order_items').select('doc_no'), companyId).eq('id', itemId).maybeSingle();
  if (at.error) throw new DbFailed(at.error.message);
  const docNo = (at.data as { doc_no: string } | null)?.doc_no;
  if (!docNo) return c.json({ error: 'not_found', message: 'That order line is not in the company you are working in.' }, 404);
  const head = await scopeToCompanyId(tx.from('mfg_sales_orders').update({ updated_at: new Date().toISOString() }), companyId)
    .eq('doc_no', docNo).select('status, local_total_sen');
  if (head.error) throw new DbFailed(head.error.message);
  const before = (head.data as Array<{ status: string; local_total_sen: number | null }> | null)?.[0] ?? null;

  const readLine = async (): Promise<SavedLine | null> => {
    const got = await scopeToCompanyId(
      tx.from('mfg_sales_order_items').select('item_code, total_sen, line_cost_sen, cancelled, cost_pct_bp, cost_typed_sen'), companyId,
    ).eq('id', itemId).maybeSingle();
    if (got.error) throw new DbFailed(got.error.message);
    return got.data as SavedLine | null;
  };
  const line = await readLine();
  if (!line || line.cancelled || !before || SO_NOT_AN_ORDER.has(before.status)) {
    return c.json({ error: 'not_a_live_order', message: `${docNo} is cancelled or still a draft, so it takes no cost.` }, 409);
  }
  const code = String(line.item_code ?? '');
  const pctBp = isCostPctBp(line.cost_pct_bp) ? line.cost_pct_bp : await loadProductCostPctBp(tx, code, companyId);
  if (pctBp == null) {
    return c.json({ error: 'no_cost_pct', message: `${code || 'This product'} has no cost % now, so its cost is set in Product Maintenance.` }, 409);
  }
  const { error: writeErr } = await scopeToCompanyId(
    tx.from('mfg_sales_order_items').update({ cost_typed_sen: costSen, cost_pct_bp: pctBp }), companyId,
  ).eq('id', itemId);
  if (writeErr) throw new DbFailed(writeErr.message);
  await recomputeTotals(tx, docNo, c);

  const now = await readLine();
  const live = await scopeToCompanyId(tx.from('mfg_sales_order_items').select('line_cost_sen'), companyId).eq('doc_no', docNo).eq('cancelled', false);
  const total = await scopeToCompanyId(tx.from('mfg_sales_orders').select('total_cost_sen, local_total_sen'), companyId).eq('doc_no', docNo).maybeSingle();
  if (live.error || total.error) throw new DbFailed((live.error ?? total.error)!.message);
  const after = total.data as { total_cost_sen: number | null; local_total_sen: number | null } | null;
  const want = pctLineCostSen(costSen, Number(now?.total_sen) || 0, pctBp);
  const sum = (live.data as Array<{ line_cost_sen: number | null }>).reduce((a, l) => a + (Number(l.line_cost_sen) || 0), 0);
  if (Number(now?.line_cost_sen) !== want || Number(after?.total_cost_sen) !== sum || Number(after?.local_total_sen) !== Number(before.local_total_sen)) {
    return c.json({ error: 'order_not_added_up', message: `${docNo} does not add up from its lines, so the cost was not saved.` }, 409);
  }
  if (Number(line.line_cost_sen) !== want || typedCostSenOf(line.cost_typed_sen) !== costSen) {
    const user = c.get('user') as { id?: string; user_metadata?: { name?: string } } | undefined;
    await recordSoAudit(tx as unknown as Db, {
      docNo, action: 'UPDATE_LINE', actorId: user?.id ?? null, actorName: user?.user_metadata?.name ?? null, statusSnapshot: before.status,
      fieldChanges: [{ field: 'itemCode', to: code }, { field: 'lineCostSen', from: line.line_cost_sen, to: want }],
      note: costSen == null ? 'Order costs: back to the cost %' : 'Order costs: cost typed by Finance',
    });
  }
  return c.json({ ok: true, itemId, costSen: want, pctBp, source: costSen == null ? 'pct' : 'typed' });
}

/** PUT /accounting/order-costs/:itemId { costSen: number | null } */
export const orderCostSaveHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, PERM)) return c.json({ error: "You don't have permission to change order costs." }, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const itemId = c.req.param('itemId') ?? '';
  if (!UUID_RE.test(itemId)) return c.json({ error: 'not_found', message: 'Which order line?' }, 404);
  let body: { costSen?: unknown } | null;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const typed = body?.costSen;
  const costSen = typed === null ? null : typedCostSenOf(typed);
  if (typed !== null && (costSen == null || costSen > MAX_COST_SEN)) {
    return c.json({ error: 'bad_cost', message: 'Enter a cost of 0 or more, or leave it empty for the product’s cost %.' }, 400);
  }
  return runScmPgCommand(c, (tx) => saveOrderCost(c, tx, co.companyId, itemId, costSen));
};
