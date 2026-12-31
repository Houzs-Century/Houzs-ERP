import { groupsOfOrders, type PerfLine, type PerfOrder } from '../../acc/performance-pnl';
import { perfDbSources, type WindowOrder } from '../routes/accounting-performance';
import { SO_NOT_AN_ORDER } from '../shared/so-deliverable-states';
import type { Place } from './department-pnl';
import { paginateAll } from './paginate-all';

type Sb = Parameters<typeof perfDbSources>[0];
type Side = 'salesSen' | 'cogsSen';

/** What each order put on these product groups, its sales or its cost, by the Performance P&L's own rules: together they are
    the groups' figure. An order with nothing on them is left out. */
export function orderShares<O extends PerfOrder>(orders: readonly O[], lines: readonly PerfLine[], groups: ReadonlySet<string>, side: Side): Array<{ order: O; sen: number }> {
  const linesOf = new Map<string, PerfLine[]>(orders.map((o) => [o.doc_no, []] as const));
  for (const l of lines) linesOf.get(l.doc_no)?.push(l);
  return orders.flatMap((order) => {
    const sen = groupsOfOrders([order], linesOf.get(order.doc_no)!).reduce((sum, g) => (groups.has(g.key) ? sum + g[side] : sum), 0);
    return sen === 0 ? [] : [{ order, sen }];
  });
}

/** An order behind a figure: its number, the day it is dated, its customer, the department that sold it, what it put there. */
export type OrderBehind = { doc: string; day: string; customer: string | null; dept: Place['dept']; sen: number };

/** The orders behind a figure of Performance's sales or cost of sales (owner 2026-12-30: 「我说的点不开是点不开看detail ledger」), one
    entry each: those dated in the window, never a draft or a cancelled one, that were sold `here`. `old`: apart from them, what
    the ones Finance marked as old would have put there (lib/old-orders.ts). */
export async function readOrdersBehind(sb: Sb, companyId: number, p: {
  from: string; to: string; groups: ReadonlySet<string>; side: Side; placeOf: (o: WindowOrder) => Place; here: (at: Place) => boolean;
}): Promise<{ ok: true; orders: OrderBehind[]; old: OrderBehind[] } | { ok: false; reason: string }> {
  const src = perfDbSources(sb, companyId, []);
  const [read, named] = await Promise.all([
    src.orders(p.from, p.to),
    paginateAll<{ doc_no: string; debtor_name: string | null }>((f, t) => sb.from('mfg_sales_orders').select('doc_no, debtor_name')
      .eq('company_id', companyId).gte('so_date', p.from).lte('so_date', p.to).order('doc_no').range(f, t)),
  ]);
  if (!read.ok) return read;
  if (named.error) return { ok: false, reason: `their customers: ${named.error.message}` };
  const soldHere = (orders: readonly WindowOrder[]) => orders.filter((o) => !SO_NOT_AN_ORDER.has(String(o.status))).map((o) => ({ ...o, at: p.placeOf(o) })).filter((o) => p.here(o.at));
  const sold = soldHere(read.orders);
  const old = soldHere(read.old);
  const lines = await src.lines([...sold, ...old].map((o) => o.doc_no));
  if (!lines.ok) return lines;
  const customerOf = new Map((named.data ?? []).map((o) => [o.doc_no, o.debtor_name] as const));
  const behind = (orders: typeof sold): OrderBehind[] => orderShares(orders, lines.lines, p.groups, p.side).map(({ order: o, sen }) => (
    { doc: o.doc_no, day: String(o.so_date).slice(0, 10), customer: customerOf.get(o.doc_no) ?? null, dept: o.at.dept, sen }));
  return { ok: true, orders: behind(sold), old: behind(old) };
}
