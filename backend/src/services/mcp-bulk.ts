import type { PendingAction } from "./mcp-store";
import type { RouteOut, RouteWriteDeps, RouteWriteRequest } from "./mcp-route-writes";
import { PENDING_TTL_MS } from "./mcp-actions";

type Obj = Record<string, unknown>;
const isPlain = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The most records one bulk change may hold. */
export const BULK_MAX = 50;
export const BULK_TOOL = "propose_bulk_change";

const refuse = (text: string, status: number, note: string): RouteOut => ({ text, isError: true, status, note, target: BULK_TOOL });

type ProposeOne = (deps: RouteWriteDeps, req: RouteWriteRequest) => Promise<RouteOut>;

const firstLine = (s: string): string => s.split("\n")[0] ?? "";

/** True when a stored route row is a bulk change rather than one record's write. */
export const isBulkPayload = (p: Obj): boolean => p.bulk === true;

/**
 * propose_bulk_change: every row goes through the one propose pipeline (catalog, never-delete, fence, switches,
 * permission, before-read as the person), existing records only, one row per record. The whole proposal is
 * always high risk: it is finished only by the person's own Approve click, which runs each row on its own.
 */
export async function proposeBulkChange(deps: RouteWriteDeps, args: Obj, company: string | null, proposeOne: ProposeOne): Promise<RouteOut> {
  const list = args.changes;
  if (!Array.isArray(list) || list.length === 0) return refuse("changes must be a list of {method, path, body}: one per record.", 400, "no rows");
  if (list.length > BULK_MAX) return refuse(`At most ${BULK_MAX} rows in one bulk change (got ${list.length}). Split it.`, 400, "too many rows");
  const rows: { payload: Obj; summary: string }[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const one: unknown = list[i];
    if (!isPlain(one) || !str(one.method) || !str(one.path)) return refuse(`Row ${i + 1}: must be {method, path, body}.`, 400, "bad row");
    const caught: { payload: Obj; summary: string }[] = [];
    const dry: RouteWriteDeps = {
      ...deps,
      createPending: async (payload, summary) => {
        caught.push({ payload, summary });
        return "captured";
      },
    };
    const out = await proposeOne(dry, { method: str(one.method), path: str(one.path), body: one.body ?? {}, company: str(one.company) || company, beforePath: null, title: null });
    if (out.isError || caught.length === 0) return refuse(`Row ${i + 1}: ${out.isError ? out.text : "could not be prepared."}`, out.isError ? out.status : 400, out.note || "row refused");
    const row = caught[0];
    if (!isPlain(row.payload.fingerprint)) return refuse(`Row ${i + 1}: a bulk change edits existing records only. Create records one by one with propose_change.`, 400, "not an existing record");
    const keys = [`path:${str(row.payload.path)}`, ...(str(row.payload.beforePath) ? [`read:${str(row.payload.beforePath)}`] : [])];
    if (keys.some((k) => seen.has(k))) return refuse(`Row ${i + 1}: ${str(row.payload.path)} is already in this bulk change. One row per record: put all its fields in one row.`, 400, "duplicate record");
    for (const k of keys) seen.add(k);
    rows.push(row);
  }
  const modules = [...new Set(rows.map((r) => str(r.payload.module) || "several"))];
  const given = str(args.title).trim().slice(0, 120);
  const title = `Bulk change: ${given || `${rows.length} records`} (${rows.length} rows).`;
  const summary = [
    title,
    `Module: ${modules.join(", ")}; risk: high (bulk change): it is finished only by your own Approve click on the approval list in the ERP`,
    "Each row is checked again when you approve: a row whose record changed since is skipped, the rest still run, and every row is logged on its own.",
    ...rows.map((r, i) => `Row ${i + 1}: ${r.summary.split("\n").slice(0, 1).join("")}\n${r.summary.split("\n").slice(1).map((l) => `  ${l}`).join("\n")}`.trim()),
  ].join("\n");
  const payload: Obj = {
    bulk: true,
    method: "BULK",
    path: "",
    company,
    module: modules.length === 1 ? modules[0] : "several",
    tier: "high",
    summary,
    rows: rows.map((r) => ({ ...r.payload, rowSummary: firstLine(r.summary) })),
  };
  const confirmationId = await deps.createPending(payload, `${BULK_TOOL} ${rows.length} rows`, PENDING_TTL_MS);
  return {
    text: JSON.stringify({
      confirmationId,
      expiresInMinutes: PENDING_TTL_MS / 60_000,
      tier: "high",
      rows: rows.length,
      summary,
      next: "Show this summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes. It is high-risk: it then waits for their own Approve on the ERP approval list.",
    }),
    isError: false,
    status: 200,
    note: "",
    target: `${BULK_TOOL} ${rows.length} rows`,
  };
}

type ConfirmOne = (deps: RouteWriteDeps, row: PendingAction, clientId: string, approvedInErp: boolean, attachment?: string, approvedFor?: number) => Promise<RouteOut>;

/** One row's outcome in a bulk run. */
export type BulkRowResult = { row: number; record: string; ok: boolean; status: number; text: string };

/**
 * Approve of a bulk change: each row runs on its own through the single-record confirm (switches, permission,
 * stale re-read, write, audit, undo record), so a row that fails or changed since is skipped and the rest go on.
 * Only the person's Approve click runs it.
 */
export async function runBulkChange(deps: RouteWriteDeps, row: PendingAction, clientId: string, approvedInErp: boolean, confirmOne: ConfirmOne, approvedFor?: number): Promise<RouteOut> {
  const target = `confirm ${row.summary}`.slice(0, 200);
  if (!approvedInErp) {
    await deps.finish(row.id, "failed", "high risk outside the ERP approval");
    return { text: "Not done: a bulk change runs only from your Approve click on the approval list in the ERP.", isError: true, status: 403, note: "high risk outside the ERP approval", target };
  }
  const stored = Array.isArray(row.payload.rows) ? row.payload.rows.filter(isPlain) : [];
  if (!stored.length || stored.length > BULK_MAX) {
    await deps.finish(row.id, "failed", "bad bulk payload");
    return { text: "Not done: this bulk change is not readable. Propose it again.", isError: true, status: 400, note: "bad bulk payload", target };
  }
  const quiet: RouteWriteDeps = { ...deps, finish: async () => {} };
  const results: BulkRowResult[] = [];
  for (let i = 0; i < stored.length; i++) {
    const payload = stored[i];
    const sub: PendingAction = { ...row, id: `${row.id}.r${i + 1}`, payload, summary: str(payload.rowSummary) || `${str(payload.method)} ${str(payload.path)}` };
    let o: RouteOut;
    try {
      o = await confirmOne(quiet, sub, clientId, true, undefined, approvedFor);
    } catch (e) {
      o = { text: `Not done: ${e instanceof Error ? e.message : String(e)}`, isError: true, status: 500, note: "row threw", target };
    }
    results.push({ row: i + 1, record: str(payload.path), ok: !o.isError, status: o.status, text: firstLine(o.text).slice(0, 300) });
  }
  const done = results.filter((r) => r.ok).length;
  const n = results.length;
  const failed = results.filter((r) => !r.ok);
  await deps.finish(row.id, done > 0 ? "done" : "failed", `${done} of ${n} rows changed`);
  const text =
    `${done === n ? "Done" : done ? "Partly done" : "Not done"}: ${done} of ${n} rows changed.` +
    (failed.length ? `\nNot done: ${failed.slice(0, 20).map((r) => `row ${r.row} ${r.record} (${r.text.replace(/^Not done:? ?/, "")})`).join("; ")}${failed.length > 20 ? ` and ${failed.length - 20} more` : ""}` : "") +
    "\nEach row is logged in the change history under your name, via the AI connector.";
  return { text, isError: done === 0, status: done === n ? 200 : done ? 207 : failed[0]?.status ?? 409, note: done === n ? "" : text.slice(0, 120), target };
}
