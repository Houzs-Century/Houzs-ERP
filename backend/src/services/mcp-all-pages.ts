/** Most rows one erp_get all_pages call collects (owner/Lim 2026-12-12: read a whole page's data in one lookup). */
export const ALL_PAGES_MAX_ROWS = 2000;
/** Most pages one all_pages call requests, whatever the page size. */
export const ALL_PAGES_MAX_PAGES = 40;

const TOTAL_KEYS = ["total", "totalCount", "total_count", "count", "totalRows", "total_rows"] as const;

export type PageShape = { rows: unknown[]; key: string | null; total: number | null };

/** The row list of one page reply: the reply itself when it is an array, else its longest top-level array. */
export function pageShape(body: unknown): PageShape | null {
  if (Array.isArray(body)) return { rows: body, key: null, total: null };
  if (!body || typeof body !== "object") return null;
  const o = body as Record<string, unknown>;
  let key: string | null = null;
  for (const [k, v] of Object.entries(o)) {
    if (Array.isArray(v) && (key === null || v.length > (o[key] as unknown[]).length)) key = k;
  }
  if (key === null) return null;
  let total: number | null = null;
  for (const t of TOTAL_KEYS) {
    const n = o[t];
    if (typeof n === "number" && Number.isFinite(n) && n >= 0) {
      total = n;
      break;
    }
  }
  return { rows: o[key] as unknown[], key, total };
}

export type PageRead = { ok: true; value: unknown } | { ok: false; message: string; status: number; note: string };

export type AllPagesResult =
  | { ok: true; rows: unknown[]; key: string | null; total: number | null; pagesRead: number; firstPage: number; stoppedBecause: string; first: unknown }
  | { ok: false; message: string; status: number; note: string };

/**
 * Read page after page of one list endpoint and join the rows. Stops on an
 * empty or short page, at the reported total, when a page repeats the first
 * page (the endpoint ignores the page parameter), or at the row / page caps.
 */
export async function readAllPages(read: (page: number) => Promise<PageRead>, startPage: number): Promise<AllPagesResult> {
  const rows: unknown[] = [];
  let shape: PageShape | null = null;
  let first: unknown = null;
  let firstKey = "";
  let pageSize = 0;
  let pagesRead = 0;
  let stoppedBecause = "last page reached";
  for (let page = startPage; ; page++) {
    if (pagesRead >= ALL_PAGES_MAX_PAGES) {
      stoppedBecause = `page cap (${ALL_PAGES_MAX_PAGES} pages) reached`;
      break;
    }
    const r = await read(page);
    if (!r.ok) {
      if (pagesRead === 0) return r;
      stoppedBecause = `page ${page} failed: ${r.message}`;
      break;
    }
    const s = pageShape(r.value);
    if (!s) {
      if (pagesRead === 0) return { ok: false, status: 400, message: "This endpoint does not return a list, so all_pages cannot page it. Call erp_get without all_pages.", note: "all_pages: not a list" };
      stoppedBecause = `page ${page} was not a list`;
      break;
    }
    pagesRead++;
    if (pagesRead === 1) {
      shape = s;
      first = r.value;
      pageSize = s.rows.length;
      firstKey = s.rows.length ? JSON.stringify(s.rows[0]) : "";
    } else if (s.rows.length && JSON.stringify(s.rows[0]) === firstKey) {
      stoppedBecause = "this endpoint ignores the page parameter: the first page is all it gives";
      pagesRead--;
      break;
    }
    rows.push(...s.rows);
    if (rows.length >= ALL_PAGES_MAX_ROWS) {
      rows.length = ALL_PAGES_MAX_ROWS;
      stoppedBecause = `row cap (${ALL_PAGES_MAX_ROWS} rows) reached`;
      break;
    }
    if (s.rows.length === 0 || s.rows.length < pageSize) break;
    if (shape?.total !== null && shape?.total !== undefined && rows.length >= shape.total) break;
  }
  return { ok: true, rows, key: shape?.key ?? null, total: shape?.total ?? null, pagesRead, firstPage: startPage, stoppedBecause, first };
}

/**
 * The joined reply: the first page's other keys kept, the row list replaced
 * by every row read, and a summary saying how far the reading went.
 */
export function joinedReply(r: Extract<AllPagesResult, { ok: true }>): unknown {
  const allPages = { rowsRead: r.rows.length, total: r.total, pagesRead: r.pagesRead, fromPage: r.firstPage, nextPage: /cap|failed|not a list/.test(r.stoppedBecause) ? r.firstPage + r.pagesRead : null, stoppedBecause: r.stoppedBecause };
  if (r.key === null) return { allPages, rows: r.rows };
  const rest = { ...(r.first as Record<string, unknown>) };
  rest[r.key] = r.rows;
  return { allPages, ...rest };
}
