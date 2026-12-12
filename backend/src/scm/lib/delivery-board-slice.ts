export function boardSlice<T extends { delivery_state: string; regions: readonly string[] }>(
  rows: T[],
  stateParam: string,
): { orders: T[]; deliveredByRegion: Record<string, number> | null } {
  if (stateParam === 'ALL') return { orders: rows, deliveredByRegion: null };
  if (stateParam !== 'OPEN') return { orders: rows.filter((o) => o.delivery_state === stateParam), deliveredByRegion: null };
  const deliveredByRegion: Record<string, number> = {};
  const orders: T[] = [];
  for (const o of rows) {
    if (o.delivery_state !== 'DELIVERED') { orders.push(o); continue; }
    for (const r of o.regions) deliveredByRegion[r] = (deliveredByRegion[r] ?? 0) + 1;
  }
  return { orders, deliveredByRegion };
}

/** For state=OPEN, set the status-DELIVERED orders aside before the per-order
 *  reads (lines, deliverable sums, DOs, balances, PO numbers): their board state
 *  is DELIVERED no matter what those reads say (derivePlanningState), so the
 *  board only needs to count them. */
export function splitDeliveredForOpen<T extends { status: string | null }>(rows: T[], open: boolean): { kept: T[]; skipped: T[] } {
  if (!open) return { kept: rows, skipped: [] };
  const kept: T[] = []; const skipped: T[] = [];
  for (const r of rows) (String(r.status ?? '').toUpperCase() === 'DELIVERED' ? skipped : kept).push(r);
  return { kept, skipped };
}

/** Fold the set-aside Delivered orders into the badges: the region-scoped
 *  counts and the per-region Delivered tally. */
export function addSkippedDelivered<T>(
  skipped: T[],
  regionsOf: (r: T) => readonly string[],
  regionParam: string,
  counts: Record<string, number>,
  deliveredByRegion: Record<string, number> | null,
): void {
  for (const r of skipped) {
    const regions = regionsOf(r);
    if (deliveredByRegion) for (const g of regions) deliveredByRegion[g] = (deliveredByRegion[g] ?? 0) + 1;
    if (regionParam === 'ALL' || regionParam === '' || regions.includes(regionParam)) {
      counts.DELIVERED = (counts.DELIVERED ?? 0) + 1;
      counts.ALL = (counts.ALL ?? 0) + 1;
    }
  }
}

/** ?docs=A,B,... -> the SO doc numbers a row refresh rebuilds (at most 100,
 *  trimmed, de-duplicated); null when the parameter is absent = the whole board. */
export function parseOnlyDocs(raw: string | undefined): string[] | null {
  if (raw == null) return null;
  return [...new Set(raw.split(',').map((d) => d.trim()).filter(Boolean))].slice(0, 100);
}

/** Narrow the SO header read to the row-refresh docs; the whole board otherwise. */
export function onlyDocsFilter<Q extends { in: (col: string, values: string[]) => Q }>(q: Q, onlyDocs: string[] | null): Q {
  return onlyDocs ? q.in('doc_no', onlyDocs) : q;
}

export type BoardDateRange = { from: string | null; to: string | null };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The board's from / to (or one day) filter on the delivery date (Lim 2026-12-12: the MCP passed from/to and got every order back). */
export function parseBoardDateRange(q: { from?: string; to?: string; date?: string }): BoardDateRange | null | 'invalid' {
  const day = q.date?.trim() || null;
  const from = (q.from?.trim() || day) ?? null;
  const to = (q.to?.trim() || day) ?? null;
  if (!from && !to) return null;
  if ((from && !DAY_RE.test(from)) || (to && !DAY_RE.test(to)) || (from && to && from > to)) return 'invalid';
  return { from, to };
}

/** A row is in the range when its delivery date is; a row with no date is not. */
export function inBoardDateRange(date: string | null | undefined, r: BoardDateRange | null): boolean {
  if (!r) return true;
  const d = (date ?? '').slice(0, 10);
  if (!DAY_RE.test(d)) return false;
  return (!r.from || d >= r.from) && (!r.to || d <= r.to);
}
