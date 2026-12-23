import type { PendingAction } from "./mcp-store";
import type { RouteOut, RouteWriteDeps, RouteWriteRequest } from "./mcp-route-writes";
import { PENDING_TTL_MS } from "./mcp-actions";
import { BULK_MAX, BULK_STALL_MS, bulkProgress, type BulkRowResult } from "./mcp-bulk-store";
import { isDeleteAction } from "./mcp-route-catalog";

export { BULK_MAX } from "./mcp-bulk-store";

type Obj = Record<string, unknown>;
const isPlain = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export const BULK_TOOL = "propose_bulk_change";
const PREPARE_AT_ONCE = 5;
/** Rows whose fields the chat summary spells out; the approval page lists every row. */
export const SUMMARY_ROWS = 30;

const refuse = (text: string, status: number, note: string): RouteOut => ({ text, isError: true, status, note, target: BULK_TOOL });

export type ProposeOne = (deps: RouteWriteDeps, req: RouteWriteRequest) => Promise<RouteOut>;
type Prepared = { payload: Obj; summary: string };
type Refused = { at: number; out: RouteOut };

const firstLine = (s: string): string => s.split("\n")[0] ?? "";

/** True when a stored route row is a bulk change rather than one record's write. */
export const isBulkPayload = (p: Obj): boolean => p.bulk === true;

/** The stored rows of a bulk change. */
export const bulkRowsOf = (p: Obj): Obj[] => (Array.isArray(p.rows) ? p.rows.filter(isPlain) : []);

async function prepareRow(deps: RouteWriteDeps, one: unknown, at: number, company: string | null, proposeOne: ProposeOne): Promise<Prepared | Refused> {
  const no = at + 1;
  if (!isPlain(one) || !str(one.method) || !str(one.path)) return { at, out: refuse(`Row ${no}: must be {method, path, body}.`, 400, "bad row") };
  /* Owner 2026-12-22: a removal is proposed one at a time, so the person reads each row before it goes; the
     approval page still lets them tick several. */
  if (isDeleteAction(str(one.method), str(one.path))) return { at, out: refuse(`Row ${no}: taking something away is proposed one at a time, not in a batch.`, 400, "delete in a batch") };
  const caught: Prepared[] = [];
  const dry: RouteWriteDeps = {
    ...deps,
    createPending: async (payload, summary) => {
      caught.push({ payload, summary: str(payload.summary) || summary });
      return "captured";
    },
  };
  const out = await proposeOne(dry, { method: str(one.method), path: str(one.path), body: one.body ?? {}, company: str(one.company) || company, beforePath: null, title: null });
  if (out.isError || caught.length === 0) return { at, out: refuse(`Row ${no}: ${out.isError ? out.text : "could not be prepared."}`, out.isError ? out.status : 400, out.note || "row refused") };
  if (!isPlain(caught[0].payload.fingerprint)) return { at, out: refuse(`Row ${no}: a bulk change edits existing records only. Create records one by one with propose_change.`, 400, "not an existing record") };
  return caught[0];
}

function recordKeys(p: Obj): string[] {
  if (typeof p.recordKey === "string") return [`record:${str(p.path)}|${p.recordKey}`];
  return [`path:${str(p.path)}`, ...(str(p.beforePath) ? [`read:${str(p.beforePath)}`] : [])];
}

/** Every row through the one propose pipeline. Strict: the first refusal ends it. Lenient (Retry): a refused row is left out and named. */
export async function prepareRows(deps: RouteWriteDeps, list: readonly unknown[], company: string | null, proposeOne: ProposeOne, lenient: boolean): Promise<{ rows: (Prepared & { at: number })[]; refused: Refused[] }> {
  let sw: ReturnType<RouteWriteDeps["switches"]> | null = null;
  const shared: RouteWriteDeps = { ...deps, switches: () => (sw ??= deps.switches()) };
  const rows: (Prepared & { at: number })[] = [];
  const refused: Refused[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < list.length; i += PREPARE_AT_ONCE) {
    const part = await Promise.all(list.slice(i, i + PREPARE_AT_ONCE).map((one, k) => prepareRow(shared, one, i + k, company, proposeOne)));
    for (const [k, r] of part.entries()) {
      let bad = "out" in r ? r : null;
      if (!("out" in r)) {
        const keys = recordKeys(r.payload);
        if (keys.some((x) => seen.has(x))) bad = { at: i + k, out: refuse(`Row ${i + k + 1}: ${str(r.payload.path)} is already in this bulk change. One row per record: put all its fields in one row.`, 400, "duplicate record") };
        else {
          for (const x of keys) seen.add(x);
          rows.push({ ...r, at: i + k });
        }
      }
      if (bad) refused.push(bad);
      if (bad && !lenient) return { rows, refused };
    }
  }
  return { rows, refused };
}

/** The stored bulk change for prepared rows: always high risk, every row with its own checks and before values. */
export function bulkPayload(rows: readonly Prepared[], given: string, company: string | null): Obj {
  const modules = [...new Set(rows.map((r) => str(r.payload.module) || "several"))];
  const name = given.trim().slice(0, 120);
  const shown = rows.slice(0, SUMMARY_ROWS);
  const summary = [
    `Bulk change: ${name || `${rows.length} records`} (${rows.length} rows).`,
    `Module: ${modules.join(", ")}; risk: high (bulk change): it is finished only by your own Approve click on the approval list in the ERP`,
    "Each row is checked again when you approve: a row whose record changed since is skipped, the rest still run, and every row is logged on its own.",
    ...shown.map((r, i) => {
      const [head, ...rest] = r.summary.split("\n");
      return `Row ${i + 1}: ${head}\n${rest.map((l) => `  ${l}`).join("\n")}`.trim();
    }),
    ...(rows.length > shown.length ? [`and ${rows.length - shown.length} more rows. The approval page lists every row before -> after and downloads them as Excel.`] : []),
  ].join("\n");
  return {
    bulk: true,
    method: "BULK",
    path: "",
    company,
    module: modules.length === 1 ? modules[0] : "several",
    tier: "high",
    title: name,
    summary,
    rows: rows.map((r) => ({ ...r.payload, summary: undefined, rowSummary: firstLine(r.summary) })),
  };
}

/**
 * propose_bulk_change: every row goes through the one propose pipeline (catalog, never-delete, fence, switches,
 * permission, before-read as the person), existing records only, one row per record. The whole proposal is
 * always high risk: it is finished only by the person's own Approve click, which runs each row on its own.
 */
export async function proposeBulkChange(deps: RouteWriteDeps, args: Obj, company: string | null, proposeOne: ProposeOne): Promise<RouteOut> {
  const list = args.changes;
  if (!Array.isArray(list) || list.length === 0) return refuse("changes must be a list of {method, path, body}: one per record.", 400, "no rows");
  if (list.length > BULK_MAX) return refuse(`At most ${BULK_MAX} rows in one bulk change (got ${list.length}). Split it.`, 400, "too many rows");
  const { rows, refused } = await prepareRows(deps, list as unknown[], company, proposeOne, false);
  if (refused.length) return refused[0].out;
  const payload = bulkPayload(rows, str(args.title), company);
  const confirmationId = await deps.createPending(payload, `${BULK_TOOL} ${rows.length} rows`, PENDING_TTL_MS);
  return {
    text: JSON.stringify({
      confirmationId,
      expiresInMinutes: PENDING_TTL_MS / 60_000,
      tier: "high",
      rows: rows.length,
      summary: payload.summary,
      next: "Show this summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes. It is high-risk: it then waits for their own Approve on the ERP approval list.",
    }),
    isError: false,
    status: 200,
    note: "",
    target: `${BULK_TOOL} ${rows.length} rows`,
  };
}

type ConfirmOne = (deps: RouteWriteDeps, row: PendingAction, clientId: string, approvedInErp: boolean, attachment?: string, approvedFor?: number) => Promise<RouteOut>;

const recordOf = (p: Obj): string => [str(p.path), str(p.recordKey)].filter(Boolean).join(" ");

/** What a bulk change came to, from its saved rows. */
export function bulkOutcome(total: number, rows: readonly BulkRowResult[]): { text: string; done: number; status: number } {
  const p = bulkProgress(total, rows);
  const done = p.done.length;
  const by = new Map(rows.map((r) => [r.row, r]));
  const failed = [...p.failed, ...p.uncertain].sort((a, b) => a - b).flatMap((n) => by.get(n) ?? []);
  const text =
    `${done === total ? "Done" : done ? "Partly done" : "Not done"}: ${done} of ${total} rows changed.` +
    (failed.length ? `\nNot done: ${failed.slice(0, 20).map((r) => `row ${r.row} ${r.record} (${r.text.replace(/^Not done:? ?/, "")})`).join("; ")}${failed.length > 20 ? ` and ${failed.length - 20} more` : ""}` : "") +
    "\nEach row is logged in the change history under your name, via the AI connector.";
  return { text, done, status: done === total ? 200 : done ? 207 : failed[0]?.status || 409 };
}

/**
 * Approve (or Continue) of a bulk change: each row runs on its own through the single-record confirm (switches,
 * permission, stale re-read, write, audit, undo record), so a row that fails or changed since is skipped and the
 * rest go on. Only the person's own click runs it. A row is marked before it runs and its result saved right
 * after, and a marked row never runs again. After about sliceMs the answer is `more`: the change stays open and
 * the page asks for the next part, so a long change is never cut off by the request limit (Hookka #1827).
 */
export async function runBulkChange(deps: RouteWriteDeps, row: PendingAction, clientId: string, approvedInErp: boolean, confirmOne: ConfirmOne, approvedFor?: number): Promise<RouteOut> {
  const target = `confirm ${row.summary}`.slice(0, 200);
  const fail = async (text: string, status: number, note: string): Promise<RouteOut> => {
    await deps.finish(row.id, "failed", note);
    return { text, isError: true, status, note, target };
  };
  if (!approvedInErp) return fail("Not done: a bulk change runs only from your Approve click on the approval list in the ERP.", 403, "high risk outside the ERP approval");
  const stored = bulkRowsOf(row.payload);
  const total = stored.length;
  if (!total || total > BULK_MAX) return fail("Not done: this bulk change is not readable. Propose it again.", 400, "bad bulk payload");
  const run = deps.bulk;
  if (!run) return fail("Not done: this bulk change cannot keep its results here. Nothing was changed.", 500, "no bulk store");
  const quiet: RouteWriteDeps = { ...deps, finish: async () => {} };
  const t0 = deps.now();
  const known = new Set((await run.rows(row.id)).map((r) => r.row));
  let ranHere = 0;
  let cut = false;
  for (let i = 0; i < total; i++) {
    if (known.has(i + 1)) continue;
    if (ranHere > 0 && deps.now() - t0 >= run.sliceMs) {
      cut = true;
      break;
    }
    if (!(await run.open(row.id))) return { text: "Stopped: this change was closed while it ran. Look at its rows on the approval page.", isError: true, status: 409, note: "closed while running", target };
    const payload = stored[i];
    if (!(await run.start(row.id, i + 1, total, recordOf(payload)))) continue;
    const sub: PendingAction = { ...row, id: `${row.id}.r${i + 1}`, payload, summary: str(payload.rowSummary) || `${str(payload.method)} ${str(payload.path)}` };
    let o: RouteOut;
    try {
      o = await confirmOne(quiet, sub, clientId, true, undefined, approvedFor);
    } catch (e) {
      o = { text: `Not done: ${e instanceof Error ? e.message : String(e)}`, isError: true, status: 500, note: "row threw", target };
    }
    await run.save(row.id, { row: i + 1, record: recordOf(payload), ok: !o.isError, status: o.status, text: firstLine(o.text).slice(0, 300), state: "ran", at: "" });
    ranHere += 1;
  }
  const rows = await run.rows(row.id);
  const busy = rows.some((r) => r.state === "uncertain" && deps.now() - Date.parse(r.at) < BULK_STALL_MS);
  if (cut || busy) return { text: `${rows.filter((r) => r.state === "ran").length} of ${total} rows have run so far.`, isError: false, status: 202, note: "", target, more: true };
  const out = bulkOutcome(total, rows);
  await deps.finish(row.id, out.done > 0 ? "done" : "failed", `${out.done} of ${total} rows changed`);
  return { text: out.text, isError: out.done === 0, status: out.status, note: out.done === total ? "" : out.text.slice(0, 120), target };
}
