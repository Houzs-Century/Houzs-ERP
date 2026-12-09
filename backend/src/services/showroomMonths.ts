// ----------------------------------------------------------------------------
// showroomMonths.ts — Project Overview's rows for a Showroom project, one per
// month (owner 2026-12-09: 「按月来做」 — a showroom opened in June shows its
// July, August ... orders in July, August ..., not all of them in June).
//
// Each month runs the event page's own engine (eventPnl.ts) over that month's
// inputs only: its orders by order date (which orders: scm/lib/showroom-project.ts),
// its books legs by entry date, its typed lines and sales entries by date. No
// rate card, no Total Sales box, no forecast and no last event: a showroom's
// costs are what is tagged to it. Every input lands in some month, so the
// months add up to the showroom's whole figure.
// ----------------------------------------------------------------------------

import type { Env } from "../types";
import { applyEventBooks, readEventBooksMany, type BooksLeg } from "../scm/lib/event-books";
import { soDisplayTotalSen, soPaidInputsOf, soPaidSen } from "../scm/shared/so-outstanding";
import { monthSpan, monthsOfShowroom, projectOfOrder, unlinkedAtShowroomSql, type ShowroomProject } from "../scm/lib/showroom-project";
import { eventPnl, type PnlLine, type SoTotals } from "./eventPnl";
import { addSoRow, noSoTotals } from "./eventPnlInputs";
import type { PnlWithLines } from "./eventPnlBatch";

/** The finance lines keyed on a project, summed as Project Overview's keyed columns. */
export type KeyedSums = {
  income: number; cogs: number; rental: number; commission: number; setup: number; transport: number; merchandise: number; other: number;
  cogsMattSofa: number; cogsBedframe: number; cogsAccessories: number; transportFee: number; transportSetup: number;
};

export type ShowroomMonthRow = {
  id: number;
  month: string;
  startDate: string;
  endDate: string;
  keyed: KeyedSums;
  salesOrders: { sen: number; costSen: number; count: number; costSplit: { mattSofa: number; bedframe: number; accessories: number } };
  collection: { totalSen: number; paidSen: number };
  pnl: PnlWithLines;
};

type Line = PnlLine & { project_id: number | string; occurred_at?: string | null; created_at?: string | null };

const n = (v: unknown): number => {
  const x = typeof v === "string" ? Number(v) : typeof v === "number" ? v : 0;
  return Number.isFinite(x) ? x : 0;
};
const monthOf = (v: unknown): string | null => {
  const s = v == null ? "" : String(v).slice(0, 7);
  return /^\d{4}-\d{2}$/.test(s) ? s : null;
};

/** The keyed columns a cost line adds to, by its category — what the Overview's
 *  project read sums in SQL (routes/projectOverview.ts). A line with no category
 *  adds to none, as NULL matches no IN / NOT IN there. */
function columnsOf(category: string | null | undefined): Array<keyof KeyedSums> {
  if (category == null) return [];
  switch (category) {
    case "cogs": case "cogs_matt_sofa": return ["cogs", "cogsMattSofa"];
    case "cogs_bedframe": return ["cogs", "cogsBedframe"];
    case "cogs_accessories": return ["cogs", "cogsAccessories"];
    case "transport": case "transport_fee": return ["transport", "transportFee"];
    case "transport_setup_dismantle": return ["transport", "transportSetup"];
    case "rental": return ["rental"];
    case "commission": return ["commission"];
    case "setup": return ["setup"];
    case "merchandise": return ["merchandise"];
    default: return ["other"];
  }
}

/** The keyed columns of some finance lines — the sums the Overview's project read makes in SQL. */
export function keyedOf(lines: readonly PnlLine[]): KeyedSums {
  const k: KeyedSums = {
    income: 0, cogs: 0, rental: 0, commission: 0, setup: 0, transport: 0, merchandise: 0, other: 0,
    cogsMattSofa: 0, cogsBedframe: 0, cogsAccessories: 0, transportFee: 0, transportSetup: 0,
  };
  for (const l of lines) {
    if (l.kind === "income") k.income += n(l.amount);
    else if (l.kind === "cost") for (const col of columnsOf(l.category)) k[col] += n(l.amount);
  }
  return k;
}

/** Each showroom's months, oldest first, showroom by showroom. `paidOf` is what
 *  the payment ledger holds for an order. A failed read says why. */
export async function showroomMonthRows(
  env: Env,
  showrooms: readonly ShowroomProject[],
  companyId: number | null,
  costCategories: readonly string[],
  paidOf: (docNo: string) => number,
  today: string,
): Promise<{ ok: true; rows: ShowroomMonthRow[] } | { ok: false; reason: string }> {
  const ids = showrooms.map((s) => s.id);
  if (ids.length === 0) return { ok: true, rows: [] };
  const marks = ids.map(() => "?").join(", ");
  const atVenue = showrooms.map(unlinkedAtShowroomSql).filter((x): x is NonNullable<typeof x> => x != null);
  try {
    const [orders, ledger, sales, books] = await Promise.all([
      env.DB.prepare(
        `SELECT doc_no, project_id, venue, so_date::text AS so_date, company_id, status, local_total_sen, total_revenue_sen, total_cost_sen, deposit_sen,
                mattress_sofa_cost_sen, bedframe_cost_sen, accessories_cost_sen, others_cost_sen, service_sen, service_cost_sen
           FROM scm.mfg_sales_orders
          WHERE (project_id IN (${marks})${atVenue.map((v) => ` OR ${v.sql}`).join("")}) AND status <> 'CANCELLED'${companyId != null ? " AND company_id = ?" : ""}`,
      ).bind(...ids, ...atVenue.flatMap((v) => v.binds), ...(companyId != null ? [companyId] : [])).all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT id, project_id, kind, category, amount, auto_source, occurred_at, created_at
           FROM project_finance_lines WHERE archived_at IS NULL AND project_id IN (${marks})`,
      ).bind(...ids).all<Line>(),
      env.DB.prepare(
        `SELECT project_id, amount, occurred_at FROM sales_entries
          WHERE archived_at IS NULL AND status != 'void' AND project_id IN (${marks})`,
      ).bind(...ids).all<{ project_id: number | string; amount: number | string; occurred_at: string | null }>(),
      readEventBooksMany(env.DB, ids, companyId),
    ]);
    if (!books.ok) return { ok: false, reason: books.reason };

    type Bucket = {
      orders: Array<Record<string, unknown>>; lines: Line[]; sales: PnlLine[]; legs: BooksLeg[];
    };
    const buckets = new Map<string, Bucket>();
    const bucket = (id: number, month: string): Bucket => {
      const k = `${id}|${month}`;
      let b = buckets.get(k);
      if (!b) { b = { orders: [], lines: [], sales: [], legs: [] }; buckets.set(k, b); }
      return b;
    };
    for (const r of orders.results ?? []) {
      const id = projectOfOrder(r as Parameters<typeof projectOfOrder>[0], showrooms);
      const month = monthOf(r.so_date);
      if (id != null && month) bucket(id, month).orders.push(r);
    }
    for (const l of ledger.results ?? []) {
      const month = monthOf(l.occurred_at) ?? monthOf(l.created_at);
      if (month) bucket(Number(l.project_id), month).lines.push(l);
    }
    for (const s of sales.results ?? []) {
      const month = monthOf(s.occurred_at);
      if (month) bucket(Number(s.project_id), month).sales.push({ kind: "income", category: "sales", amount: n(s.amount), source: "sales_entry" });
    }
    for (const [id, legs] of books.byProject) {
      for (const leg of legs) {
        const month = monthOf(leg.entry_date);
        if (month) bucket(id, month).legs.push(leg);
      }
    }

    const rows: ShowroomMonthRow[] = [];
    for (const s of showrooms) {
      const months = new Set(monthsOfShowroom(s, today));
      for (const k of buckets.keys()) if (k.startsWith(`${s.id}|`)) months.add(k.slice(k.indexOf("|") + 1));
      for (const month of [...months].sort()) {
        const b = buckets.get(`${s.id}|${month}`) ?? { orders: [], lines: [], sales: [], legs: [] };
        const so: SoTotals = noSoTotals();
        const salesOrders = { sen: 0, costSen: 0, count: 0, costSplit: { mattSofa: 0, bedframe: 0, accessories: 0 } };
        const collection = { totalSen: 0, paidSen: 0 };
        for (const o of b.orders) {
          addSoRow(so, o);
          const paid = soPaidInputsOf(o, paidOf(String(o.doc_no ?? "")));
          collection.totalSen += soDisplayTotalSen(paid);
          collection.paidSen += soPaidSen(paid);
          if (String(o.status ?? "") === "DRAFT") continue;
          salesOrders.sen += n(o.local_total_sen);
          salesOrders.costSen += n(o.total_cost_sen);
          salesOrders.count += 1;
          salesOrders.costSplit.mattSofa += n(o.mattress_sofa_cost_sen);
          salesOrders.costSplit.bedframe += n(o.bedframe_cost_sen);
          salesOrders.costSplit.accessories += n(o.accessories_cost_sen) + n(o.others_cost_sen);
        }
        const applied = applyEventBooks(s.id, b.lines, { ok: true, legs: b.legs }, costCategories);
        const lines: PnlLine[] = [...applied.lines, ...b.sales];
        rows.push({
          id: s.id, month, ...monthSpan(s, month),
          keyed: keyedOf(b.lines),
          salesOrders,
          collection,
          pnl: {
            lines,
            booksRows: [...applied.books.rows],
            pnl: eventPnl({ lines, booksRows: new Set(applied.books.rows), lumpSales: null, so, rate: null }),
          },
        });
      }
    }
    return { ok: true, rows };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
