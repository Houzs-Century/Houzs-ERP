import type { Env } from "../types";
import { timingSafeEqualStr } from "../services/auth";
import { readVisitDate, VISIT_DATES_MAX } from "./case-visit-dates";
import { normSheetDate, UPDATES_MAX } from "./delivery-sheet-feed";
import type { PutBackResult } from "./system-upgrade-held";

/**
 * One call from outside that arrived during maintenance, as it lies encrypted in the box. `path` has the query but no host.
 * `link` is the customer's or supplier's own; the key of another system is never stored. `provisional` is the number given
 * to the sender in place of the real one, which does not exist yet.
 */
export interface KeptCall {
  door: DoorName;
  method: string;
  path: string;
  type: string;
  body: string | null;
  file: { parts: number; bytes: number } | null;
  link: string | null;
  provisional: number | null;
  sheetCompany: "HOUZS" | "2990" | null;
}

export type DoorName = "form-case" | "form-file" | "form-file-by-order" | "case-dates" | "sheet" | "survey" | "customer-page" | "supplier-page";

type Said = { status: number; body: Record<string, unknown> };
type Reply = { status: number; body: Record<string, unknown> };

/**
 * How one outside door is kept. `sender` checks the caller without the database, null = not this door's. `isPublic`: limited
 * by address. `fileFor`: the largest file, null = words. `inOrder`: later calls wait behind kept ones, as the last must win.
 * `repeatable` false: sending it twice would write it twice. `reply`: the door's own answer shape; a 4xx is given and not kept.
 */
export interface Door {
  name: DoorName;
  takes: (method: string, path: string) => boolean;
  sender: (request: Request, path: string, env: Env) => Pick<KeptCall, "link" | "sheetCompany"> | null;
  isPublic: boolean;
  fileFor: (method: string, path: string) => number | null;
  inOrder: boolean;
  repeatable: boolean;
  reply: (body: string | null, provisional: number | null) => Reply;
  refs: (call: KeptCall) => string[];
  result: (said: Said, call: KeptCall) => PutBackResult;
}

const MB = 1024 * 1024;
/** Real case numbers are database integers, far below this. */
export const FIRST_PROVISIONAL = 9_000_000_000_000;
const LINK = /^[A-Za-z0-9_-]{32,64}$/;

export const newProvisional = (): number => FIRST_PROVISIONAL + crypto.getRandomValues(new Uint32Array(1))[0];

const query = (call: KeptCall): URLSearchParams => new URL(call.path, "https://kept").searchParams;
export const provisionalCase = (path: string): number | null => {
  const id = Number(new URL(path, "https://kept").searchParams.get("case_id"));
  return id >= FIRST_PROVISIONAL ? id : null;
};

export function readBody(body: string | null): Record<string, unknown> | null {
  try {
    const read: unknown = JSON.parse(body ?? "{}");
    return typeof read === "object" && read !== null && !Array.isArray(read) ? read as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

const SHEETS = [
  { company: "HOUZS", keyOf: (env: Env) => env.SHEET_SYNC_KEY },
  { company: "2990", keyOf: (env: Env) => env.SHEET_SYNC_KEY_2990 },
] as const;

const withKey = (request: Request, expected: string | undefined): boolean =>
  !!expected && timingSafeEqualStr(request.headers.get("X-Intake-Key") ?? "", expected);
const fromForm = (request: Request, _path: string, env: Env) => (withKey(request, env.FORM_INTAKE_KEY) ? { link: null, sheetCompany: null } : null);
const fromCaseSheet = (request: Request, _path: string, env: Env) =>
  (withKey(request, env.SHEET_SYNC_KEY) || withKey(request, env.FORM_INTAKE_KEY) ? { link: null, sheetCompany: null } : null);
const fromLink = (request: Request) => {
  const link = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1] ?? "";
  return LINK.test(link) ? { link, sheetCompany: null } : null;
};

const words = (said: Said): string => (typeof said.body.error === "string" ? said.body.error : "");
const aPerson = (why: string): PutBackResult => ({ finished: false, why, retry: false });
const isDone = ({ status }: Said): boolean => status === 200 || status === 201;
const NOT_SAVED = "The system could not save it.";
const GONE_LINK = "The link of this page no longer works.";

function plainResult(said: Said): PutBackResult {
  if (isDone(said)) return { finished: true };
  if (said.status === 401) return aPerson(GONE_LINK);
  if (said.status >= 500) return aPerson(`${NOT_SAVED} Look first if it is in already.`);
  return aPerson(words(said) || NOT_SAVED);
}

type SheetRow = { DocNo?: unknown; Remark4?: unknown; ExpiryDate?: unknown };
const sheetRows = (body: string | null): SheetRow[] | null => {
  const { updates } = readBody(body) ?? {};
  return Array.isArray(updates) ? updates as SheetRow[] : null;
};

export const sheetRowsOf = (call: KeptCall): { docNo: string; remark4: string | null; expiryDate: string | null }[] =>
  (sheetRows(call.body) ?? []).map((row) => ({
    docNo: String(row.DocNo ?? "").trim(), remark4: row.Remark4 == null ? null : String(row.Remark4), expiryDate: String(row.ExpiryDate ?? "").trim() || null,
  }));

function neverWritten(row: SheetRow): string | null {
  if (!String(row.DocNo ?? "").trim()) return "no_doc_no";
  const typed = String(row.ExpiryDate ?? "").trim();
  if (typed && !normSheetDate(typed)) return "bad_date";
  return row.Remark4 == null && !typed ? "nothing_to_write" : null;
}

const SHEET_WHY: Partial<Record<string, string>> = {
  no_order: "The order was not found.",
  changed_later: "Somebody changed this order after the sheet did. Nothing was overwritten.",
};

function sheetResult(said: Said, call: KeptCall): PutBackResult {
  const rows = sheetRows(call.body) ?? [];
  const results = Array.isArray(said.body.results) ? said.body.results as { ok?: unknown; skipped?: unknown }[] : null;
  if (said.status !== 200 || results?.length !== rows.length) return { finished: false, why: NOT_SAVED, retry: true };
  const open = rows.flatMap((row, i) => (results[i].ok === true || neverWritten(row) ? [] : [{ row, skipped: results[i].skipped }]));
  if (open.length === 0) return { finished: true };
  const whys = [...new Set(open.map(({ skipped }) => SHEET_WHY[typeof skipped === "string" ? skipped : ""] ?? NOT_SAVED))];
  return {
    finished: false, why: whys.join(" "), retry: open.some(({ skipped }) => skipped !== "changed_later"),
    left: { ...call, body: JSON.stringify({ updates: open.map(({ row }) => row) }) },
  };
}

const visitRows = (body: string | null): unknown[] => {
  const { updates } = readBody(body) ?? {};
  return Array.isArray(updates) ? updates : [];
};
const readable = (row: unknown): boolean => {
  const { assrNo, col, date } = readVisitDate(row);
  return !!(assrNo && col && date);
};
export const visitDatesOf = (call: KeptCall) => visitRows(call.body).map(readVisitDate).filter((row) => row.assrNo);

function visitResult(said: Said, call: KeptCall): PutBackResult {
  const rows = visitRows(call.body);
  const results = Array.isArray(said.body.results) ? said.body.results as { ok?: unknown; skipped?: unknown }[] : null;
  if (said.status !== 200 || results?.length !== rows.length) return { finished: false, why: NOT_SAVED, retry: true };
  const open = rows.map((row, i) => ({ row, changed: results[i].skipped === "changed_later", saved: results[i].ok === true })).filter(({ row, saved }) => !saved && readable(row));
  if (open.length === 0) return { finished: true };
  return {
    finished: false, retry: open.some(({ changed }) => !changed), left: { ...call, body: JSON.stringify({ updates: open.map(({ row }) => row) }) },
    why: [open.some(({ changed }) => changed) && "Somebody changed this service case after the sheet did. Nothing was overwritten.", open.some(({ changed }) => !changed) && "The service case was not found."].filter(Boolean).join(" "),
  };
}

const exactly = (method: string, path: string) => (m: string, p: string): boolean => m === method && p === path;
const noFile = (): null => null;

const DOORS: readonly Door[] = [
  {
    name: "form-case", takes: exactly("POST", "/api/assr-form-intake"), sender: fromForm, isPublic: false, fileFor: noFile, inOrder: false, repeatable: false,
    reply: (body, id) => {
      const { values } = readBody(body) ?? {};
      if (typeof values !== "object" || values === null) return { status: 400, body: { error: "values object is required" } };
      return { status: 201, body: { ok: true, id, held: true } };
    },
    refs: (call) => [`case:${call.provisional}`],
    result: plainResult,
  },
  {
    name: "form-file", takes: exactly("POST", "/api/assr-form-intake/attachments"), sender: fromForm, isPublic: false, fileFor: () => 40 * MB, inOrder: false, repeatable: false,
    reply: (_body, id) => ({ status: 201, body: { ok: true, id, held: true } }),
    refs: (call) => [`case:${query(call).get("case_id")}`],
    result: plainResult,
  },
  {
    name: "form-file-by-order", takes: exactly("POST", "/api/assr-form-intake/attachments-by-so"), sender: fromForm, isPublic: false, fileFor: () => 40 * MB, inOrder: false, repeatable: false,
    reply: (_body, id) => ({ status: 201, body: { ok: true, id, held: true } }),
    refs: () => [],
    result: plainResult,
  },
  {
    name: "case-dates", takes: exactly("POST", "/api/assr-form-intake/delivery-dates"), sender: fromCaseSheet, isPublic: false, fileFor: noFile, inOrder: true, repeatable: true,
    reply: (body) => {
      const rows = visitRows(body);
      if (rows.length === 0) return { status: 400, body: { error: "updates array is required" } };
      if (rows.length > VISIT_DATES_MAX) return { status: 413, body: { error: "too many updates in one call" } };
      const results = rows.map((row) => {
        const { assrNo, col, date } = readVisitDate(row);
        return assrNo && col && date ? { assr_no: assrNo, ok: true, held: true, [col]: date } : { assr_no: assrNo || null, skipped: "bad_input" };
      });
      return { status: 200, body: { ok: true, results } };
    },
    refs: (call) => visitDatesOf(call).map((row) => `visit:${row.assrNo}`),
    result: visitResult,
  },
  {
    name: "sheet", takes: exactly("POST", "/api/delivery-sheet/updates"), isPublic: false, fileFor: noFile, inOrder: true, repeatable: true,
    sender: (request, _path, env) => {
      const sheet = SHEETS.find(({ keyOf }) => withKey(request, keyOf(env)));
      return sheet ? { link: null, sheetCompany: sheet.company } : null;
    },
    reply: (body) => {
      const rows = sheetRows(body);
      if (!rows) return { status: 400, body: { error: "bad_request", message: "updates[] required" } };
      if (rows.length > UPDATES_MAX) return { status: 413, body: { error: "too_many", max: UPDATES_MAX } };
      const results = rows.map((row) => {
        const skipped = neverWritten(row);
        return skipped ? { DocNo: row.DocNo ?? null, skipped } : { DocNo: String(row.DocNo).trim(), ok: true, held: true };
      });
      return { status: 200, body: { count: rows.length, written: results.filter((r) => "ok" in r).length, results } };
    },
    refs: (call) => (sheetRows(call.body) ?? []).filter((row) => row.DocNo).map((row) => `order:${String(row.DocNo).trim()}`),
    result: sheetResult,
  },
  {
    name: "survey", takes: (m, p) => m === "POST" && /^\/api\/survey\/[^/]+$/.test(p), isPublic: true, fileFor: noFile, inOrder: false, repeatable: false,
    sender: (_request, path) => {
      const link = path.slice("/api/survey/".length);
      return LINK.test(link) ? { link, sheetCompany: null } : null;
    },
    reply: (body) => {
      const rating = Number(readBody(body)?.rating);
      return rating >= 1 && rating <= 5 ? { status: 200, body: { ok: true, held: true } } : { status: 400, body: { error: "Rating must be 1–5" } };
    },
    refs: (call) => [`link:${call.link}`],
    result: (said) => (said.status === 409 ? aPerson("This customer had answered already. The first answer was kept.") : said.status === 404 ? aPerson(GONE_LINK) : plainResult(said)),
  },
  {
    name: "customer-page",
    takes: (m, p) => (m === "POST" && /^\/api\/portal\/case\/(comments|(comments|attachments)\/\d+\/archive)$/.test(p)) || (m === "PUT" && p === "/api/portal/case/attachments"),
    sender: fromLink, isPublic: true, fileFor: (m) => (m === "PUT" ? 10 * MB : null), inOrder: false, repeatable: false,
    reply: (_body, id) => ({ status: 200, body: { ok: true, id, held: true } }),
    refs: (call) => [`link:${call.link}`],
    result: (said, call) => (said.status === 404 && call.path.endsWith("/archive") ? { finished: true } : plainResult(said)),
  },
  {
    name: "supplier-page",
    takes: (m, p) => (m === "POST" && /^\/api\/supplier-portal\/(accept|quote|remarks|attachments\/\d+\/archive)$/.test(p)) || (m === "PUT" && /^\/api\/supplier-portal\/(service-note|attachments)$/.test(p)),
    sender: fromLink, isPublic: true, fileFor: (m, p) => (m === "PUT" && p.endsWith("/attachments") ? 10 * MB : null), inOrder: true, repeatable: false,
    reply: (_body, id) => ({ status: 200, body: { ok: true, id, held: true } }),
    refs: (call) => [`link:${call.link}`],
    result: (said, call) => (said.status === 404 && call.path.endsWith("/archive") ? { finished: true } : plainResult(said)),
  },
];

export const doorFor = (method: string, path: string): Door | null => DOORS.find((d) => d.takes(method, path)) ?? null;

export function doorOf(call: KeptCall): Door {
  const door = DOORS.find((d) => d.name === call.door);
  if (!door) throw new Error(`no door is called ${call.door}`);
  return door;
}

/** The key goes on again when the call is put back; only the link of a customer or supplier was stored with it. */
export function headersOf(call: KeptCall, env: Env): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": call.type };
  const key = call.door === "case-dates" ? env.SHEET_SYNC_KEY || env.FORM_INTAKE_KEY : call.door.startsWith("form-") ? env.FORM_INTAKE_KEY : SHEETS.find((s) => s.company === call.sheetCompany)?.keyOf(env);
  if (key) headers["X-Intake-Key"] = key;
  if (call.link && call.door !== "survey") headers.Authorization = `Bearer ${call.link}`;
  return headers;
}
