
import type { Env } from "../types";
import { soDisplayTotalSen, soPaidInputsOf } from "../scm/shared/so-outstanding";
import { eventPnl, type CostRate, type EventPnl, type PnlLine, type SoTotals } from "./eventPnl";
import { loadShowrooms, projectOfOrder, unlinkedAtShowroomSql } from "../scm/lib/showroom-project";

const n = (v: unknown): number => {
  const x = typeof v === "string" ? Number(v) : typeof v === "number" ? v : 0;
  return Number.isFinite(x) ? x : 0;
};

/** An empty order total. */
export const noSoTotals = (): SoTotals => ({ count: 0, salesRm: 0, serviceRm: 0, serviceCostRm: 0, costRm: { mattSofa: 0, bedframe: 0, accessories: 0, others: 0 } });

/** Add one order header (status not CANCELLED) to a total, in RM. */
export function addSoRow(t: SoTotals, r: Record<string, unknown>): void {
  t.count += 1;
  t.salesRm += (soDisplayTotalSen(soPaidInputsOf({ local_total_sen: n(r.local_total_sen), total_revenue_sen: n(r.total_revenue_sen) }, 0)) - n(r.service_sen)) / 100;
  t.serviceRm += n(r.service_sen) / 100;
  t.serviceCostRm += n(r.service_cost_sen) / 100;
  t.costRm.mattSofa += n(r.mattress_sofa_cost_sen) / 100;
  t.costRm.bedframe += n(r.bedframe_cost_sen) / 100;
  t.costRm.accessories += n(r.accessories_cost_sen) / 100;
  t.costRm.others += n(r.others_cost_sen) / 100;
}

/** Several fairs' opened orders at once, in RM, by event — the one read the
 *  event page (one id) and the Projects list (a page of ids) share. A Showroom
 *  project also counts the orders linked to no project sold at its venue since
 *  it opened (scm/lib/showroom-project.ts). Throws on a failed read. A fair with
 *  no order is absent from the map. */
export async function loadFairSoTotalsMany(env: Env, projectIds: readonly number[], companyId: number | null): Promise<Map<number, SoTotals>> {
  const out = new Map<number, SoTotals>();
  const ids = [...new Set(projectIds)];
  if (ids.length === 0) return out;
  const showrooms = [...(await loadShowrooms(env.DB, ids, companyId)).values()];
  const atVenue = showrooms.map(unlinkedAtShowroomSql).filter((x): x is NonNullable<typeof x> => x != null);
  const res = await env.DB.prepare(
    `SELECT project_id, venue, so_date::text AS so_date, company_id, local_total_sen, total_revenue_sen, mattress_sofa_cost_sen, bedframe_cost_sen,
            accessories_cost_sen, others_cost_sen, service_sen, service_cost_sen
       FROM scm.mfg_sales_orders
      WHERE (project_id IN (${ids.map(() => "?").join(", ")})${atVenue.map((v) => ` OR ${v.sql}`).join("")}) AND status <> 'CANCELLED'${companyId != null ? " AND company_id = ?" : ""}`,
  ).bind(...ids, ...atVenue.flatMap((v) => v.binds), ...(companyId != null ? [companyId] : [])).all<Record<string, unknown>>();
  for (const r of res.results ?? []) {
    const id = projectOfOrder(r as Parameters<typeof projectOfOrder>[0], showrooms);
    if (id == null) continue;
    const t = out.get(id) ?? noSoTotals();
    addSoRow(t, r);
    out.set(id, t);
  }
  return out;
}

/** The fair's opened orders, in RM. Throws on a failed read. */
export async function loadFairSoTotals(env: Env, projectId: number, companyId: number | null): Promise<SoTotals> {
  return (await loadFairSoTotalsMany(env, [projectId], companyId)).get(projectId) ?? noSoTotals();
}

/** Several brands' rate cards, by brand. Throws on a failed read. */
export async function loadCostRates(env: Env, brands: ReadonlyArray<string | null | undefined>): Promise<Map<string, CostRate>> {
  const out = new Map<string, CostRate>();
  const list = [...new Set(brands.map((b) => (b ?? "").trim()).filter(Boolean))];
  if (list.length === 0) return out;
  const res = await env.DB.prepare(
    `SELECT brand, transport_pct, merchandise_pct, commission_normal_pct, commission_boost_pct, boost_min_gp_pct, boost_min_sales
       FROM project_cost_rates WHERE brand IN (${list.map(() => "?").join(", ")})`,
  ).bind(...list).all<Record<string, unknown>>();
  const opt = (v: unknown) => (v == null ? null : n(v));
  for (const r of res.results ?? []) {
    out.set(String(r.brand ?? "").trim(), {
      transport_pct: n(r.transport_pct),
      merchandise_pct: n(r.merchandise_pct),
      commission_normal_pct: n(r.commission_normal_pct),
      commission_boost_pct: opt(r.commission_boost_pct),
      boost_min_gp_pct: opt(r.boost_min_gp_pct),
      boost_min_sales: opt(r.boost_min_sales),
    });
  }
  return out;
}

/** The brand's rate card, or null when it has none. Throws on a failed read. */
export async function loadCostRate(env: Env, brand: string | null | undefined): Promise<CostRate | null> {
  return (await loadCostRates(env, [brand])).get((brand ?? "").trim()) ?? null;
}

/** The event's two P&Ls, or null when its orders or rate card could not be read. */
export async function loadEventPnl(
  env: Env,
  project: { id: number; brand: string | null | undefined; companyId: number | null },
  lines: readonly PnlLine[],
  booksRows: readonly string[],
  lumpSales: number | null,
): Promise<EventPnl | null> {
  try {
    const [so, rate] = await Promise.all([
      loadFairSoTotals(env, project.id, project.companyId),
      loadCostRate(env, project.brand),
    ]);
    return eventPnl({ lines, booksRows: new Set(booksRows), lumpSales, so, rate });
  } catch {
    return null;
  }
}
