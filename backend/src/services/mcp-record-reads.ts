import SPEC_JSON from "./mcp-record-reads.json";
import type { AuthUser } from "./auth";
import { hasPermission } from "./permissions";
import { routeClosed, WRITE_CATALOG, type CatalogRoute, type RouteGate } from "./mcp-route-catalog";
import { gatesPass } from "./mcp-route-writes";
import { financeHiddenForUser, isDirectorUser, isFinanceViewer, isProductCostViewer, isSalesDirectorUser } from "./pmsAccess";
import { scopedEmployeeIds } from "../routes/lib/hr-confirmer-scope";
import { isCrewScopedUser } from "./projectGates";
import { userCanWriteScmConfig } from "./positionPolicy";
import { hasPositionCapability } from "./positionCapabilities";
import { PAY_PERMISSIONS, PRICE_RULE_PERMISSIONS, redactMoney, type MoneySight } from "./mcp-access";
import { PROBLEMS_CAPABILITY } from "../scm/lib/delivery-problems";
import { APPROVE_PERMISSION } from "./announcementApproval";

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
  live?: string[];
  ownerIn?: "active";
  perm?: string[];
  check?: ReadCheck;
  selfOr?: { col: string; perm: string[] };
  rowScope?: RowScope;
  show?: string[];
};

/** A row filter the screen's own list applies: an approver pinned to some employees, a salesperson's team, a crew member's events. */
export type RowScope = { kind: "confirmerEmployees" | "salesCreator" | "projectCrew"; col: string; via?: { table: string; fk: string } };

/** What a row filter needs to look up; the route wires the database. */
export type RowScopeDeps = {
  salesScopeIds: () => Promise<string[] | null>;
  projectVia: (via: { table: string; fk: string }, id: unknown) => Promise<unknown>;
  crewedOn: (projectId: number) => Promise<boolean>;
};

export type ReadSpec = ReadTarget | { variantParam: number; variants: Record<string, ReadTarget>; perm?: string[] };

/** The checks some write handlers make in their own code, beyond a permission key, that the reader makes too. */
export const READ_CHECKS = {
  mailAdmin: (u: AuthUser) => hasPermission(u.permissions_set, "mail_center.manage"),
  financeViewer: (u: AuthUser) => !financeHiddenForUser(u),
  scmConfigWrite: (u: AuthUser) => userCanWriteScmConfig(u),
  deliveryProblemsSettle: (u: AuthUser) => hasPositionCapability(u, PROBLEMS_CAPABILITY),
  announcementsManager: (u: AuthUser) =>
    ["*", "announcements.write", APPROVE_PERMISSION].some((p) => hasPermission(u.permissions_set, p)) || isSalesDirectorUser(u),
} as const satisfies Record<string, (u: AuthUser) => boolean>;

export type ReadCheck = keyof typeof READ_CHECKS;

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

const KNOWN_GATES: ReadonlySet<string> = new Set(["requirePermission", "requireHouzsPerm", "requireAnyPermission", "requirePageAccess", "requireHrRead", "requireScmAccess", "scmAreaGuard", "requirePermissionOrSalesDirector"]);

/** The write's route gates, read strictly: a gate the reader does not know, or one with no permission named, refuses. */
export function gatesPassStrictly(user: AuthUser, gates: readonly RouteGate[], method: string): boolean {
  if (hasPermission(user.permissions_set, "*")) return true;
  for (const g of gates) {
    if (!KNOWN_GATES.has(g.kind)) return false;
    if (g.kind !== "requireScmAccess" && g.kind !== "requireHrRead" && g.args.length === 0) return false;
    if (g.kind === "requirePermissionOrSalesDirector" && !(hasPermission(user.permissions_set, g.args[0] ?? "") || isSalesDirectorUser(user))) return false;
  }
  return gatesPass(user, gates.filter((g) => g.kind !== "requirePermissionOrSalesDirector"), method).ok;
}

/** May this person read the record: the permission and in-handler check the writes make in their own code, then the route gates of at least one write that reads it first. */
export function mayRead(user: AuthUser, slug: string, perm: readonly string[], check?: ReadCheck): boolean {
  const all = hasPermission(user.permissions_set, "*");
  if (perm.length && !all && !perm.some((p) => hasPermission(user.permissions_set, p))) return false;
  if (check && !all && !READ_CHECKS[check](user)) return false;
  return writesReadBy(slug).some((w) => gatesPassStrictly(user, w.gates, w.method));
}

/** A row only its own author (or a holder of one of the permissions) may open. */
export function rowOpenTo(user: AuthUser, selfOr: ReadTarget["selfOr"], row: Record<string, unknown>): boolean {
  if (!selfOr) return true;
  if (["*", ...selfOr.perm].some((p) => hasPermission(user.permissions_set, p))) return true;
  return row[selfOr.col] !== null && row[selfOr.col] !== undefined && Number(row[selfOr.col]) === user.id;
}

/** Does the row pass the same row filter the screen's list applies for this person? */
export async function rowInScope(user: AuthUser, scope: RowScope | undefined, row: Record<string, unknown>, deps: RowScopeDeps): Promise<boolean> {
  if (!scope || hasPermission(user.permissions_set, "*")) return true;
  const value = row[scope.col];
  if (scope.kind === "confirmerEmployees") {
    const pinned = scopedEmployeeIds(user.id);
    return !pinned || pinned.has(Number(value));
  }
  if (scope.kind === "salesCreator") {
    const ids = await deps.salesScopeIds();
    return !ids || ids.includes(String(value));
  }
  if (!isCrewScopedUser(user)) return true;
  const projectId = Number(scope.via ? await deps.projectVia(scope.via, value) : value);
  return Number.isInteger(projectId) && projectId > 0 && (await deps.crewedOn(projectId));
}

/** May this person see every salesperson's documents (the screens' canViewAllSales, on the real caller)? */
export function seesAllSales(user: AuthUser): boolean {
  return hasPermission(user.permissions_set, "scm.so.view_all") || isDirectorUser(user);
}

/** Which money, pay and price-rule fields this person may see in a record read (cost and margin only while costing is shown at all; product cost has its own cohort). */
export function readSight(user: AuthUser, costingShown: boolean): MoneySight {
  const has = (keys: readonly string[]) => keys.some((k) => hasPermission(user.permissions_set, k));
  return { finance: costingShown && isFinanceViewer(user), productCost: isProductCostViewer(user), pay: has(PAY_PERMISSIONS), priceRules: has(PRICE_RULE_PERMISSIONS) };
}

/** Only the columns a reader names, when it names any: a mailbox gives its settings, a cashier never their PIN. */
export function shownColumns(t: ReadTarget, row: Record<string, unknown>): Record<string, unknown> {
  return t.show ? Object.fromEntries(t.show.map((k) => [k, row[k] ?? null])) : row;
}

/** The record with the money fields this person may not see taken out. */
export function stripForSight(row: Record<string, unknown>, sight: MoneySight): Record<string, unknown> {
  return redactMoney(row, sight).value as Record<string, unknown>;
}

/** Every table and column name in the specs is a plain identifier, so they can be spliced into SQL. */
export function specProblems(): string[] {
  const out: string[] = [];
  const check = (slug: string, t: ReadTarget) => {
    for (const n of [t.table, ...t.cols, ...(t.live ?? []), t.companyCol, t.ownerCol, t.parent?.table, t.parent?.fk, t.selfOr?.col, t.rowScope?.col, t.rowScope?.via?.table, t.rowScope?.via?.fk, ...(t.show ?? [])]) if (n !== undefined && !IDENT.test(n)) out.push(`${slug}: ${n}`);
    if (t.scope === "owner" && !t.ownerCol) out.push(`${slug}: owner scope without ownerCol`);
    if (t.parent && t.db !== "sql") out.push(`${slug}: a parent check is only for sql readers`);
    if (t.check && !Object.prototype.hasOwnProperty.call(READ_CHECKS, t.check)) out.push(`${slug}: unknown check ${t.check}`);
    if (t.rowScope?.kind === "salesCreator" && t.db !== "sb") out.push(`${slug}: the sales scope is only for supabase readers`);
    if (t.rowScope?.via && t.db !== "sql") out.push(`${slug}: a row scope via another table is only for sql readers`);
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
