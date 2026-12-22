import type { DocRead } from "./mcp-get-document";
import type { CatalogRoute } from "./mcp-route-catalog";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const word = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

/**
 * Where an edit without a record id in its path finds what it replaces (Hookka #1833, #1838, #1839): the page to
 * read, the row that matches the body, and how the page names the fields the change sends. `{key}` is the body's own
 * value, `{key|other}` the word used when it is empty.
 */
export type CurrentValue = {
  read: string;
  list?: string;
  match?: Record<string, string>;
  at?: string;
  as?: string;
  fields?: Record<string, string | { from: string; each: Record<string, string> }>;
};

const fill = (t: string, body: Obj, enc: (s: string) => string): string => t.replace(/\{([^}|]+)(?:\|([^}]*))?\}/g, (_m, k: string, other: string | undefined) => enc(word(body[k]) || (other ?? "")));

function atPath(doc: unknown, path: string, body: Obj): unknown {
  let cur: unknown = doc;
  for (const part of path.split(".").filter(Boolean)) cur = obj(cur)[fill(part, body, (s) => s)];
  return cur;
}

/** True when the body names the row this route edits; without it the call makes a new row (or the ERP refuses it). */
export const namesCurrent = (cur: CurrentValue, body: Obj): boolean => Object.keys(cur.match ?? {}).every((k) => word(body[k]) !== "");

/** The page an edit without a record id is checked against, or null when it makes a new row. */
export function currentPath(route: CatalogRoute, body: Obj): string | null {
  const cur = route.current;
  return cur && namesCurrent(cur, body) ? fill(cur.read, body, encodeURIComponent) : null;
}

/** The one record such an edit replaces, out of what its page answered, under the names the body uses. A row that is not there yet reads as empty fields. */
export function currentRecord(cur: CurrentValue, body: Obj, page: unknown): Obj {
  let row: unknown = page;
  if (cur.list !== undefined) {
    const rows = cur.list ? atPath(page, cur.list, body) : page;
    row = Array.isArray(rows) ? rows.find((r) => Object.entries(cur.match ?? {}).every(([k, f]) => word(atPath(r, f, body)).toUpperCase() === word(body[k]).toUpperCase())) : undefined;
  }
  if (cur.at) row = atPath(row, cur.at, body);
  const out: Obj = cur.as ? { [cur.as]: row ?? null } : { ...obj(row) };
  for (const [key, from] of Object.entries(cur.fields ?? {})) {
    if (typeof from === "string") out[key] = atPath(row, from, body) ?? null;
    else {
      const rows = atPath(row, from.from, body);
      out[key] = Array.isArray(rows) ? rows.map((r) => Object.fromEntries(Object.entries(from.each).map(([k, f]) => [k, atPath(r, f, body) ?? null]))) : [];
    }
  }
  for (const k of Object.keys(body)) if (out[k] === undefined && (row === undefined || row === null)) out[k] = null;
  for (const k of identityKeys(cur)) if (body[k] !== undefined) out[k] = body[k];
  return out;
}

/** The body keys that only say which row is meant. */
export function identityKeys(cur: CurrentValue): string[] {
  const named = [cur.read, cur.at ?? ""].flatMap((t) => [...t.matchAll(/\{([^}|]+)/g)].map((m) => m[1]));
  return [...new Set([...Object.keys(cur.match ?? {}), ...named])];
}

/** Read the record a change is about, as the person: the page itself, or for an edit without a record id the one row it replaces. */
export async function readRecord(read: (path: string, company: string | null) => Promise<DocRead>, route: CatalogRoute, path: string, body: Obj, company: string | null): Promise<DocRead> {
  const r = await read(path, company);
  return r.ok && route.current ? { ...r, value: currentRecord(route.current, body, r.value) } : r;
}
