/*
 * What an opened removal takes away, shown to the person before it goes (owner 2026-12-22, 全部开放).
 *
 * The AI may propose a removal only on a route the owner opened by name, and only when THIS code can read the row
 * first and show it. The row is found by the last id in the path inside the page the catalog names (`removes.page` /
 * `list` / `key`), or - with no page named - it is the record the route's own `before` reads. A row that cannot be
 * found is refused: a removal the person cannot see is never proposed.
 */
import type { DocRead } from "./mcp-get-document";
import { beforePathFor, type CatalogRoute } from "./mcp-route-catalog";
import { fmtMoneySen } from "../scm/shared/format";
import { show } from "./mcp-route-writes";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

export type RemovalResult = { ok: true; lines: string[]; pin: string } | { ok: false; why: string };

const NOISE_KEY = /^(id|.*_id|.*Id|uuid|company|company_id|companyId|created_at|createdAt|updated_at|updatedAt|created_by|createdBy|updated_by|updatedBy|deleted_at|version|row_version)$/;
const SEN_KEY = /(_sen|Sen)$/;
const MAX_FIELDS = 14;

/** The last `:param` in a route path: the id of the row that goes. */
export function removalKeyParam(path: string): string | null {
  const names = [...path.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]);
  return names.length ? names[names.length - 1] : null;
}

/** Why this `find` query is refused, or null: a plain query string, no path, no escapes to decode. */
export function findRefusal(find: string): string | null {
  if (find.length > 200) return "find is too long: give just the page's own filters, e.g. period=2026-12.";
  if (!/^[A-Za-z0-9_=&.:,+\-[\]]*$/.test(find)) return "find takes only plain filters such as date=2026-12-01&page=2 (letters, digits, = and &).";
  return null;
}

const rowsAt = (page: unknown, list: string | undefined): unknown[] | null => {
  if (list === undefined) return Array.isArray(page) ? page : null;
  let cur: unknown = page;
  for (const part of list.split(".").filter(Boolean)) cur = Array.isArray(cur) ? cur.flatMap((x) => obj(x)[part] ?? []) : obj(cur)[part];
  return Array.isArray(cur) ? cur : null;
};

function unwrap(value: Obj): Obj {
  if (Object.values(value).some((v) => v !== null && typeof v !== "object")) return value;
  const nested = Object.values(value).filter((v) => v !== null && typeof v === "object" && !Array.isArray(v));
  return nested.length === 1 ? obj(nested[0]) : value;
}

/** One readable line per field of the row: no ids, no stamps, no nested tables; amounts in sen as RM. */
export function removalLines(row: Obj, only?: readonly string[]): string[] {
  const out: string[] = [];
  if (only) {
    for (const k of only) if (row[k] !== null && row[k] !== undefined && row[k] !== "") out.push(`- ${k.replace(SEN_KEY, "")}: ${SEN_KEY.test(k) && typeof row[k] === "number" ? fmtMoneySen(row[k]) : show(row[k])}`);
    return out;
  }
  for (const [k, v] of Object.entries(row)) {
    if (out.length >= MAX_FIELDS) break;
    if (NOISE_KEY.test(k)) continue;
    if (v === null || v === undefined || v === "") continue;
    if (typeof v === "object") continue;
    if (SEN_KEY.test(k) && typeof v === "number") {
      out.push(`- ${k.replace(SEN_KEY, "")}: ${fmtMoneySen(v)}`);
      continue;
    }
    out.push(`- ${k}: ${show(v)}`);
  }
  return out;
}

/** The page an opened removal reads its row from, with `{parent}` filled and the person's own filters added. */
export function removalPath(route: CatalogRoute, params: Record<string, string>, parent: string, find: string): { ok: true; path: string } | { ok: false; why: string } {
  const page = route.removes?.page;
  if (page === undefined) {
    const before = beforePathFor(route, params);
    if (!before) return { ok: false, why: `this route has no page the AI can read first, so it cannot show you what would go (${route.method} ${route.path})` };
    return { ok: true, path: before };
  }
  if (page.includes("{parent}") && !parent) return { ok: false, why: "say which record it is on (parent), so the AI can read the row first and show it to you" };
  const filled = page.replace("{parent}", encodeURIComponent(parent)).replace(/:([A-Za-z_][A-Za-z0-9_]*)(?:\{[^/}]*\})?/g, (_m, n: string) => encodeURIComponent(params[n] ?? ""));
  return { ok: true, path: find ? `${filled}${filled.includes("?") ? "&" : "?"}${find}` : filled };
}

/**
 * The card for one opened removal: read the row as the person, show it in full, and pin it so a confirm refuses
 * once it has moved. Nothing is written here.
 */
export async function removalCard(
  read: (path: string, company: string | null) => Promise<DocRead>,
  route: CatalogRoute,
  params: Record<string, string>,
  company: string | null,
  find: string,
  parent: string,
): Promise<RemovalResult> {
  const bad = findRefusal(find);
  if (bad) return { ok: false, why: bad };
  const where = removalPath(route, params, parent, find);
  if (!where.ok) return { ok: false, why: where.why };
  const got = await read(where.path, company);
  if (!got.ok) {
    const why = got.status === 404 ? "it is not in this company, or not in your scope" : got.status === 401 || got.status === 403 ? "you may not open it" : got.message;
    return { ok: false, why: `the record could not be read as you (${why})` };
  }
  let row: Obj;
  if (route.removes?.page === undefined) {
    row = unwrap(obj(got.value));
  } else {
    const keyParam = removalKeyParam(route.path);
    const keyField = route.removes.key ?? "id";
    const want = keyParam ? params[keyParam] ?? "" : "";
    if (!want) return { ok: false, why: `the path carries no id for the row on ${where.path}, so the AI cannot show you which one would go` };
    const rows = rowsAt(got.value, route.removes.list);
    if (rows === null) return { ok: false, why: `the list that holds it could not be read on ${where.path}, so the AI cannot show you what would go` };
    const found = rows.map(obj).find((r) => String(r[keyField] ?? "") === want);
    if (!found) return { ok: false, why: `${want || "that row"} is not on ${where.path}${find ? "" : " (if the page needs a date or period, pass it as find)"}, so the AI cannot show you what would go` };
    row = found;
  }
  for (const [k, allowed] of Object.entries(route.removes?.only ?? {})) {
    if (!allowed.includes(String(row[k]))) return { ok: false, why: `its ${k} is ${show(row[k])}, and the ERP takes it away only while it is ${allowed.join(" or ")}` };
  }
  const about = route.removes?.about;
  const on: string[] = [];
  if (about) {
    const page = about.page.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_m, n: string) => encodeURIComponent(params[n] ?? ""));
    const r = await read(page, company);
    if (!r.ok) return { ok: false, why: "the record it belongs to could not be read as you" };
    const flat = [obj(r.value), ...Object.values(obj(r.value)).map(obj)].find((o) => about.show.some((k) => k in o)) ?? {};
    on.push(...removalLines(flat, about.show));
    if (!on.length) return { ok: false, why: "the record it belongs to holds nothing the AI can show you" };
  }
  const own = removalLines(row, route.removes?.show);
  const fields = own.length ? [...on, ...own] : [];
  if (!fields.length) return { ok: false, why: "the row holds nothing the AI can show you, so it will not propose taking it away" };
  const gone = route.removes?.gone ?? (route.removes?.archived ? "It is archived: it leaves every list, and only the ERP can bring it back." : "It is deleted, and the AI cannot bring it back.");
  return {
    ok: true,
    lines: [`This takes away ${route.removes?.what ?? "this record"}:`, ...fields, gone],
    pin: JSON.stringify(fields),
  };
}
