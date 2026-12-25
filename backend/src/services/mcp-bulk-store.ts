import type { Env } from "../types";

type Db = Env["DB"];
type Obj = Record<string, unknown>;

/** The most records one bulk change may hold (owner decision for the connector, Hookka #1835). */
export const BULK_MAX = 500;
/** Rows one counted action stands for in the recorded weight (Hookka #1782). */
export const BULK_ROWS_PER_ACTION = 10;
/** One request runs a bulk change for about this long, then the page asks for the next part (Hookka #1827). */
export const BULK_SLICE_MS = 18_000;
/** No row moved for this long: the run stopped part way. */
export const BULK_STALL_MS = 5 * 60_000;
/** How long after the Approve click the rest may still be run with Continue; after that it is sent again with Retry. */
export const BULK_CONTINUE_MS = 24 * 3_600_000;

/** The weight recorded for a bulk change of this many rows. */
export const bulkWeight = (rows: number): number => Math.max(1, Math.ceil(rows / BULK_ROWS_PER_ACTION));

/**
 * The size recorded with a stored change: one per 10 rows of a bulk change, one per step of a job, else one.
 * A record only; nothing is refused by it (owner 2026-12-25).
 */
export const actionWeight = (payload: Obj): number =>
  payload.bulk === true && Array.isArray(payload.rows) ? (payload.job === true ? Math.max(1, payload.rows.length) : bulkWeight(payload.rows.length)) : 1;

/**
 * One row of a bulk run: ran (with its result), or uncertain (started, its request was cut off before a result was
 * saved). `made` is the id the ERP gave a record this step OPENED, so a later step of the same job card can hang
 * on it even when the run was continued in a later request (owner 2026-12-24).
 */
export type BulkRowResult = { row: number; record: string; ok: boolean; status: number; text: string; state: "ran" | "uncertain"; at: string; made?: string };

/** Where a bulk run keeps its rows: a mark before a row runs, its result right after, so no row ever runs twice. */
export type BulkRun = {
  sliceMs: number;
  rows(id: string): Promise<BulkRowResult[]>;
  open(id: string): Promise<boolean>;
  start(id: string, row: number, total: number, record: string): Promise<boolean>;
  save(id: string, r: BulkRowResult): Promise<void>;
};

const s = (v: unknown): string => (v === undefined || v === null ? "" : v instanceof Date ? v.toISOString() : String(v));

/** The saved rows of these bulk changes, by change id, in row order. */
export async function bulkRowsFor(db: Db, ids: readonly string[]): Promise<Map<string, BulkRowResult[]>> {
  const out = new Map<string, BulkRowResult[]>();
  if (!ids.length) return out;
  const r = await db
    .prepare(`SELECT id, row_no, record, started_at, done_at, ok, status, result, made FROM mcp_bulk_row_results WHERE id IN (${ids.map(() => "?").join(", ")}) ORDER BY id, row_no`)
    .bind(...ids)
    .all<Obj>();
  for (const x of r.results) {
    const ran = !!s(x.done_at);
    const one: BulkRowResult = {
      row: Number(x.row_no),
      record: s(x.record),
      ok: ran && (x.ok === true || x.ok === 1),
      status: Number(x.status ?? 0),
      text: ran ? s(x.result) : "Started, but no result was saved: check this record in the ERP.",
      state: ran ? "ran" : "uncertain",
      at: s(x.done_at) || s(x.started_at),
      ...(s(x.made) ? { made: s(x.made) } : {}),
    };
    out.set(s(x.id), [...(out.get(s(x.id)) ?? []), one]);
  }
  return out;
}

/** The bulk run store on the database. `userId` is the person whose change it is. */
export function bulkRunStore(db: Db, userId: number, sliceMs = BULK_SLICE_MS): BulkRun {
  return {
    sliceMs,
    rows: async (id) => (await bulkRowsFor(db, [id])).get(id) ?? [],
    open: async (id) => !!(await db.prepare("SELECT id FROM mcp_pending_actions WHERE id = ? AND outcome = 'approved'").bind(id).first<Obj>()),
    start: async (id, row, total, record) =>
      !!(await db
        .prepare("INSERT INTO mcp_bulk_row_results (id, row_no, user_id, record, total, started_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id, row_no) DO NOTHING RETURNING row_no")
        .bind(id, row, userId, record.slice(0, 200), total, new Date().toISOString())
        .first<Obj>()),
    save: async (id, r) => {
      await db
        .prepare("UPDATE mcp_bulk_row_results SET done_at = ?, ok = ?, status = ?, result = ?, made = ? WHERE id = ? AND row_no = ?")
        .bind(new Date().toISOString(), r.ok, r.status, r.text.slice(0, 300), (r.made ?? "").slice(0, 200) || null, id, r.row)
        .run();
    },
  };
}

/** True when nobody can say whether this text's write landed. */
export const saysNotKnown = (text: string): boolean => /^Not known: /.test(text);
/** True for a row whose write may have landed: no answer came back, or the ERP stopped with an error part way. */
export const rowNotKnown = (r: BulkRowResult): boolean => r.state === "uncertain" || saysNotKnown(r.text);

/** Which rows (1-based) ran and were refused, are uncertain, or have not run. */
export function bulkProgress(total: number, rows: readonly BulkRowResult[]): { done: number[]; failed: number[]; uncertain: number[]; notRun: number[] } {
  const by = new Map(rows.map((r) => [r.row, r]));
  const out = { done: [] as number[], failed: [] as number[], uncertain: [] as number[], notRun: [] as number[] };
  for (let i = 1; i <= total; i++) {
    const r = by.get(i);
    (!r ? out.notRun : r.state === "uncertain" ? out.uncertain : r.ok ? out.done : out.failed).push(i);
  }
  return out;
}

/** An approved bulk change without an end: still running, or stopped part way (no row moved for BULK_STALL_MS). */
export function bulkRunState(usedAt: string, rows: readonly BulkRowResult[], now: number): "running" | "stopped" {
  const last = Math.max(Date.parse(usedAt) || 0, ...rows.map((r) => Date.parse(r.at) || 0));
  return now - last > BULK_STALL_MS ? "stopped" : "running";
}
