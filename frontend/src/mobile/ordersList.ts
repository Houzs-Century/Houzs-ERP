import { authedFetch } from "../vendor/scm/lib/authed-fetch";
import { appendSoListFilterParams } from "../vendor/scm/lib/so-list-filter-state";
import { soDatePresetRange, soTodayYmd, type SoListFilter } from "../vendor/shared/so-list-filter-model";
import type { SoCardFacts } from "../vendor/scm/lib/so-card-status";

export type SoRow = {
  doc_no: string; debtor_name: string | null; status: string | null;
  sales_location: string | null; warehouse_name: string | null;
  customer_state: string | null; ref: string | null; po_doc_no: string | null;
  customer_so_no: string | null;
  branding: string | null; first_item_branding: string | null;
  first_item_category: string | null;
  customer_delivery_date: string | null; amended_delivery_date?: string | null; processing_date: string | null;
  customer_deliver_by_date?: string | null;
  so_date: string | null; created_at: string | null;
  local_total_sen: number | null; total_revenue_sen: number | null; paid_total_sen: number | null;
  balance_sen: number | null; balance_sen_live: number | null;
  planning_state: string | null;
  shipped_qty?: number | null;
  card_facts?: SoCardFacts | null;
  is_fully_ready: boolean | null; is_main_ready: boolean | null; ready_categories: string[] | null;
  /* Union of per-line source-PO chips (owner 2026-08-02) — the mobile twin of
     the desktop list's PO No. column: shipped consumed batches ∪ READY
     projections, from the ONE shared resolver. `converted_po_nos` (the POs
     this SO's lines were raised INTO) rides alongside since 2026-08-11 and
     renders as muted provenance chips — without it the card showed nothing at
     all for a CONFIRMED, not-yet-shipped order that HAS a purchase order.
     Both surfaces derive the split from lib/soPoChips. */
  source_po_union?: string[] | null;
  converted_po_nos?: string[] | null;
  source_po_adj?: boolean;
};

export type SoListPage = {
  salesOrders?: SoRow[]; total?: number; page?: number; pageSize?: number;
  statusCounts?: Record<string, number>;
  aggregates?: { revenueSen: number; outstandingSen: number; paidSen: number };
};

export type Range = "all" | "this-month" | "last-month" | "next-month" | "this-year";
const PAGE_SIZE = 30;
/* The same windows the desktop SO filter uses, counted from today in Malaysia —
   not the phone's own clock and zone (owner 2026-11-09). */
function rangeToDates(range: Range): { from?: string; to?: string } {
  if (range === "all") return {};
  const today = soTodayYmd(new Date());
  if (range === "this-year") return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
  return soDatePresetRange(range === "this-month" ? "this_month" : range === "last-month" ? "last_month" : "next_month", today);
}

export type OrdersView = { status: string; range: Range; q: string; filters: readonly SoListFilter[] };

/** How the phone Orders list opens: every order, nothing searched or filtered. */
export const OPENING_VIEW: OrdersView = { status: "all", range: "all", q: "", filters: [] };

/** The phone Orders list, page by page. The start-up and the page ask with this, so they share one request. */
export function ordersListQuery({ status, range, q, filters }: OrdersView) {
  const params = (page: number): string => {
    const p = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), sort: "so_date:desc", lines: "0" });
    if (status !== "all") p.set("status", status.toUpperCase());
    const { from, to } = rangeToDates(range);
    if (from) p.set("from", from);
    if (to) p.set("to", to);
    if (q) p.set("q", q);
    appendSoListFilterParams(p, filters);
    return p.toString();
  };
  return {
    queryKey: ["mobile-so-list-paged", status, range, q, filters.map((r) => `${r.field}:${r.op}:${r.value}`).join("|")],
    queryFn: ({ pageParam, signal }: { pageParam: number; signal?: AbortSignal }) =>
      authedFetch<SoListPage>(`/mfg-sales-orders?${params(pageParam)}`, { signal }),
    initialPageParam: 0,
    getNextPageParam: (last: SoListPage, pages: SoListPage[]) => {
      const loaded = pages.reduce((n, p) => n + (p.salesOrders?.length ?? 0), 0);
      return loaded < (last.total ?? 0) ? pages.length : undefined;
    },
    staleTime: 30_000,
  };
}
