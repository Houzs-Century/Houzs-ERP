import SPEC_JSON from "./mcp-record-reads.json";
import type { AuthUser } from "./auth";
import { hasPermission } from "./permissions";
import { routeClosed, WRITE_CATALOG, type CatalogRoute } from "./mcp-route-catalog";
import { gatesPass } from "./mcp-route-writes";

/** Where the before-readers live: GET /api/record-reads/<slug>/<param>[/<param>]. */
export const RECORD_READ_BASE = "/api/record-reads";

export type ReadScope = "active" | "allowed" | "allowedList" | "none" | "owner";

export type ReadTarget = {
  db: "sb" | "sql";
  table: string;
  cols: string[];
  scope: ReadScope;
  companyCol?: string;
  ownerCol?: string;
  parent?: { table: string; fk: string };
  perm?: string[];
};

export type ReadSpec = ReadTarget | { variantParam: number; variants: Record<string, ReadTarget>; perm?: string[] };

/** Every before-reader, by slug (owner 2026-12-16: close the MCP coverage gaps). */
export const RECORD_READS: Readonly<Record<string, ReadSpec>> = (SPEC_JSON as { readers: Record<string, ReadSpec> }).readers;

const IDENT = /^[a-z_][a-z0-9_]*$/;

/** The table, key columns and scope one read hits, with the values for its key columns; null when the slug or variant is unknown. */
export function resolveRead(slug: string, values: string[]): { target: ReadTarget; keys: string[]; perm: string[] } | null {
  if (!Object.prototype.hasOwnProperty.call(RECORD_READS, slug)) return null;
  const spec = RECORD_READS[slug];
  if ("variants" in spec) {
    const pick = values[spec.variantParam] ?? "";
    const name = Object.keys(spec.variants).find((k) => k.toLowerCase() === pick.toLowerCase());
    if (!name) return null;
    const target = spec.variants[name];
    const keys = values.filter((_v, i) => i !== spec.variantParam);
    return keys.length === target.cols.length ? { target, keys, perm: [...(spec.perm ?? []), ...(target.perm ?? [])] } : null;
  }
  return values.length === spec.cols.length ? { target: spec, keys: values, perm: spec.perm ?? [] } : null;
}

/** The catalogued writes whose before-read is this slug. */
export function writesReadBy(slug: string): CatalogRoute[] {
  const prefix = `${RECORD_READ_BASE}/${slug}/`;
  return WRITE_CATALOG.filter((r) => !routeClosed(r) && typeof r.before === "string" && r.before.startsWith(prefix));
}

/** May this person read the record: they pass the gates of at least one write that reads it first, and any extra permission the handlers check themselves. */
export function mayRead(user: AuthUser, slug: string, perm: readonly string[]): boolean {
  if (perm.length && !hasPermission(user.permissions_set, "*") && !perm.some((p) => hasPermission(user.permissions_set, p))) return false;
  return writesReadBy(slug).some((w) => gatesPass(user, w.gates, w.method).ok);
}

/** Every table and column name in the specs is a plain identifier, so they can be spliced into SQL. */
export function specProblems(): string[] {
  const out: string[] = [];
  const check = (slug: string, t: ReadTarget) => {
    for (const n of [t.table, ...t.cols, t.companyCol, t.ownerCol, t.parent?.table, t.parent?.fk]) if (n !== undefined && !IDENT.test(n)) out.push(`${slug}: ${n}`);
    if (t.scope === "owner" && !t.ownerCol) out.push(`${slug}: owner scope without ownerCol`);
    if (t.parent && t.db !== "sql") out.push(`${slug}: a parent check is only for sql readers`);
  };
  for (const [slug, s] of Object.entries(RECORD_READS)) {
    if ("variants" in s) for (const [k, t] of Object.entries(s.variants)) check(`${slug}:${k}`, t);
    else check(slug, s);
  }
  return out;
}

/** Is a row's company list (a JSON array of company ids; empty or null = every company) open to these companies? */
export function companyListOpen(raw: unknown, allowed: number[] | undefined): boolean {
  if (allowed === undefined) return true;
  let ids: unknown = raw;
  if (typeof raw === "string") {
    try {
      ids = raw.trim() ? JSON.parse(raw) : [];
    } catch {
      return false;
    }
  }
  if (ids === null || ids === undefined) return true;
  if (!Array.isArray(ids)) return false;
  return ids.length === 0 || ids.some((x) => allowed.includes(Number(x)));
}
