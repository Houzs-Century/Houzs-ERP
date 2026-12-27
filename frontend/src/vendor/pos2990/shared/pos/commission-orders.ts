// ----------------------------------------------------------------------------
// The orders a commission period is worked out from, and their lines, as Houzs gives them.
// The RULES are in ./commission-revenue.ts and ./commission-kpi-units.ts; this file is the walk.
// `read` is a GET as the person who asks: the POS's authedFetch, or the AI Connector's own
// (owner 2026-12-25), so that both count the same orders.
// ----------------------------------------------------------------------------

import type { CommissionLine } from './commission-kpi-units';
import { deliveryFeeTaken, earnsCommission, foldSoRevenue, type DeliveryFeeTaken, type SalespersonRevenue } from './commission-revenue';
import type { DeliveryFeeDeduction } from './commission-wire';
import { readMoney, readMoneyOrNull } from './houzs-money-keys';

export type Read = <T>(path: string) => Promise<T>;

/* ── the orders ────────────────────────────────────────────────────────────── */

/** One SO header row, as either backend spells it. */
type SoHeader = Record<string, unknown>;

/* The so_date window is honoured ONLY on the paginated path — the legacy branch
   ignores from/to and hands back the newest 500 orders whatever the range. So
   `page` is always sent, and the pages are walked. pageSize is capped at 100
   server-side. */
const PAGE_SIZE = 100;
/* 40 pages = 4,000 orders. A commission period is a month (66 company-wide in
   August 2026), so this is ~5 years of headroom; it exists so a mis-typed range
   cannot turn one screen into a hundred requests. Hitting it reports a mismatch
   rather than a short total. */
const MAX_PAGES = 40;

/** One commission-eligible order, reduced to what the engine needs. */
export interface CommissionOrder {
  docNo: string;
  salespersonId: string;
  /** Goods before the item-KPI exclusion, less `deliveryFee`. 0 when the per-category columns were
   *  finance-gated for this reader — read `goodsKnown` on the fold, not this. */
  goodsCenti: number;
  /** False when those goods columns were hidden from this reader. */
  goodsKnown: boolean;
  /** The order's total revenue (goods, delivery and service); null if unread. */
  totalCenti: number | null;
  /** The delivery fee not collected that was taken off `goodsCenti`; null = none. */
  deliveryFee: DeliveryFeeTaken | null;
  /** YYYY-MM-DD — decides which item-KPI rules were in force (effectiveFrom). */
  soDate: string | null;
}

export interface CommissionRevenue {
  byStaff: Map<string, SalespersonRevenue>;
  /** The eligible orders themselves — the item-KPI pass needs their doc numbers,
   *  and the engine needs goods per salesperson. Same filter as the fold, from
   *  the same rows, so the two can never describe different order sets. */
  orders: CommissionOrder[];
  /** True when the rows read are fewer than the server's count, or it gave none —
   *  the fold is incomplete. */
  truncated: boolean;
}

/** Every order dated in a range that earns commission. */
export async function readCommissionRevenue(
  read: Read,
  deductionsOf: () => Promise<DeliveryFeeDeduction[]>,
  from: string,
  to: string,
): Promise<CommissionRevenue> {
  /* The deductions come first and in the same read: one that failed stops the
     report, and every figure built on these orders (goods, targets, what a
     close records per order) already has them off. */
  const deductions = new Map((await deductionsOf()).map((d) => [d.docNo, d]));
  const rows: SoHeader[] = [];
  let total: number | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(PAGE_SIZE),
      from,
      to,
      /* NO status param. The commission filter runs in foldSoRevenue; asking
         the server for one tab would silently drop the others, and `all` is
         a spelling only Houzs normalises away (2990's older list applied it
         literally and matched zero rows). Omitting it means "every status"
         on both. */
    });
    const body = await read<{ salesOrders?: SoHeader[]; total?: number }>(
      `/mfg-sales-orders?${params.toString()}`,
    );
    const batch = body.salesOrders ?? [];
    rows.push(...batch);
    total = typeof body.total === 'number' ? body.total : null;
    if (batch.length === 0 || total === null || rows.length >= total) break;
  }
  /* Complete only when the server's count says every row was read. No count
     (2990's legacy list: the newest 500 whatever the range) or a stop at
     MAX_PAGES is a short read. */
  const truncated = total === null || rows.length < total;
  /* Built from the SAME rows and the SAME predicate as the fold above — a
     second filter here is how the report and the KPI pass would end up
     describing different orders. */
  const orders: CommissionOrder[] = [];
  for (const r of rows) {
    if (!earnsCommission(r.status, r.on_hold)) continue;
    const sp = typeof r.salesperson_id === 'string' ? r.salesperson_id : null;
    const docNo = typeof r.doc_no === 'string' ? r.doc_no : null;
    if (!sp || !docNo) continue;
    const goods = ['mattress_sofa', 'bedframe', 'accessories', 'others']
      .map((base) => readMoneyOrNull(r, base));
    const goodsCenti = goods.reduce<number>((s2, g) => s2 + (g ?? 0), 0);
    const goodsKnown = goods.some((g) => g !== null);
    const deliveryFee = goodsKnown ? deliveryFeeTaken(goodsCenti, deductions.get(docNo)) : null;
    orders.push({
      docNo,
      salespersonId: sp,
      goodsCenti: goodsCenti - (deliveryFee?.centi ?? 0),
      goodsKnown,
      deliveryFee,
      totalCenti: readMoneyOrNull(r, 'total_revenue'),
      soDate: typeof r.so_date === 'string' ? r.so_date.slice(0, 10) : null,
    });
  }
  return { byStaff: foldSoRevenue(rows, deductions), orders, truncated };
}

/* ── their lines ───────────────────────────────────────────────────────────── */

/** Orders per read of GET /mfg-sales-orders/lines-batch (the route takes 200). */
export const LINES_CHUNK = 100;

/** Doc numbers in sorted chunks, so a chunk keeps its cache key whatever order
 *  the same orders arrive in. */
export const chunkDocNos = (docNos: string[], size: number): string[][] => {
  const sorted = [...new Set(docNos)].sort();
  const out: string[][] = [];
  for (let i = 0; i < sorted.length; i += size) out.push(sorted.slice(i, i + size));
  return out;
};

export interface OrderLines { docNo: string; lines: CommissionLine[] }

/** An HTTP 404 from any client: the POS one throws "404 …", the ERP one carries
 *  `status`, the AI Connector's the answer's own code. */
const isNotFound = (e: unknown): boolean =>
  (typeof e === 'object' && e !== null && ((e as { status?: unknown }).status === 404 || (e as { code?: unknown }).code === 'not_found'))
  || (e instanceof Error && /^404\b/.test(e.message));

/** One GET /:docNo/items per order, six at a time: the way before the batch route. */
const readOneByOne = async (read: Read, docNos: string[]): Promise<OrderLines[]> => {
  const out: OrderLines[] = [];
  for (let i = 0; i < docNos.length; i += 6) {
    out.push(...await Promise.all(docNos.slice(i, i + 6).map(async (docNo) => {
      const body = await read<{ items?: Record<string, unknown>[] }>(
        `/mfg-sales-orders/${encodeURIComponent(docNo)}/items`,
      );
      return { docNo, lines: (body.items ?? []).filter(notCancelled).map(toLine) };
    })));
  }
  return out;
};

/** The lines of a chunk of orders in one read. One read per order took 25 s
 *  for a 234-order period (owner 2026-12-10 「加载很慢」). A backend without the
 *  batch route answers 404, and the chunk is then read one order at a time.
 *  An order missing from the answer is a failed read, never an empty order. */
export const readOrderLines = async (read: Read, docNos: string[]): Promise<OrderLines[]> => {
  let body: { lines?: Record<string, Record<string, unknown>[] | undefined> };
  try {
    body = await read(`/mfg-sales-orders/lines-batch?docNos=${docNos.map(encodeURIComponent).join(',')}`);
  } catch (e) {
    if (isNotFound(e)) return readOneByOne(read, docNos);
    throw e;
  }
  const byDoc = body.lines ?? {};
  const missing = docNos.filter((d) => !Array.isArray(byDoc[d]));
  if (missing.length > 0) {
    throw new Error(`The lines of ${missing.length} order(s) could not be read: ${missing.slice(0, 5).join(', ')}`);
  }
  return docNos.map((docNo) => ({ docNo, lines: (byDoc[docNo] ?? []).filter(notCancelled).map(toLine) }));
};

const notCancelled = (r: Record<string, unknown>): boolean => r.cancelled !== true;

const str = (v: unknown): string | null => {
  const s = String(v ?? '').trim();
  return s || null;
};

export const toLine = (r: Record<string, unknown>): CommissionLine => {
  const variants = (r.variants ?? {}) as Record<string, unknown>;
  const specials = Array.isArray(variants.specials) ? variants.specials : [];
  return {
    itemCode: String(r.item_code ?? ''),
    qty: Number(r.qty ?? 0),
    totalCenti: readMoney(r, 'total'),
    specialSurchargeCenti: readMoney(r, 'special_order_price'),
    itemGroup: str(r.item_group),
    buildKey: str(variants.buildKey),
    fabricId: str(variants.fabricId),
    /* The handover writes the add-on CODES as plain strings
       (pos-handover-so.ts: `v.specials = config.specialIds`). The `{ code }`
       shape is kept in case an older order carries it. */
    specialCodes: specials
      .map((s) => str(typeof s === 'string' ? s : (s as { code?: unknown })?.code))
      .filter((s): s is string => !!s),
    specialChoices: (variants.specialChoices && typeof variants.specialChoices === 'object'
      ? variants.specialChoices : {}) as Record<string, string[]>,
    /* A persisted split build STRIPS variants.cells, so the compartment comes
       off the module's own SKU suffix — `ANNSA-1A(LHF)` → `1A(LHF)`. That is the
       key the per-compartment fabric override (migration 0184) is stored under. */
    compartmentCode: compartmentOf(String(r.item_code ?? '')),
  };
};

/** The compartment code a module SKU occupies: everything after the FIRST dash.
 *  `ANNSA-1A(LHF)` → `1A(LHF)`. Returns null when the code carries no suffix. */
export const compartmentOf = (itemCode: string): string | null => {
  const i = itemCode.indexOf('-');
  return i > 0 ? itemCode.slice(i + 1) || null : null;
};
