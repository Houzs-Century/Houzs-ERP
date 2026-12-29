import { groupsOfOrders } from '../../acc/performance-pnl';
import { perfDbSources, type WindowOrder } from '../routes/accounting-performance';
import { SO_NOT_AN_ORDER } from '../shared/so-deliverable-states';
import type { ForecastAccount } from '../shared/forecast-pnl';
import { loadShowroomsOf } from './department-showrooms-load';
import type { GroupAccounts } from './forecast-fairs';
import { groupAccounts, placeSalesAverages } from './forecast-place-averages';

type Sb = Parameters<typeof perfDbSources>[0];

/** What each place of a company that sells in its showrooms took in orders over a window, a month's average on the sales
    accounts of their products: what the Performance view counts for a place with no sales typed, from the orders alone (the
    view reads the books besides, placeColumnsOver); `open`: those places. Nothing for a company with no Showroom project. */
export async function readPlaceSales(env: { DB?: unknown }, sb: Sb, companyId: number, p: {
  bound: readonly GroupAccounts[]; accounts: readonly ForecastAccount[]; window: { from: string; to: string; months: readonly string[] };
}): Promise<{ ok: true; averages: Record<string, Record<string, number>>; open: string[] } | { ok: false; reason: string }> {
  const src = perfDbSources(sb, companyId, []);
  const [show, orders] = await Promise.all([loadShowroomsOf(env, companyId), src.orders(p.window.from, p.window.to)]);
  if (!show.ok) return { ok: false, reason: `the showrooms: ${show.reason}` };
  if (!show.at) return { ok: true, averages: {}, open: [] };
  if (!orders.ok) return { ok: false, reason: `the places' orders: ${orders.reason}` };
  const live = orders.orders.filter((o) => !SO_NOT_AN_ORDER.has(String(o.status)));
  const lines = await src.lines(live.map((o) => o.doc_no));
  if (!lines.ok) return { ok: false, reason: `the places' order lines: ${lines.reason}` };
  const byPlace = new Map<string, WindowOrder[]>();
  for (const o of live) {
    const at = show.at.placeOf({ ...o, company_id: companyId });
    const key = at.unit ?? at.dept;
    byPlace.set(key, [...(byPlace.get(key) ?? []), o]);
  }
  const sold = new Map([...byPlace].map(([key, its]) => [key, groupsOfOrders(its, lines.lines)] as const));
  return { ok: true, averages: placeSalesAverages(sold, groupAccounts(p.bound, p.accounts), p.window.months.length), open: ['exhibition', ...show.at.units.map((u) => u.key)] };
}
