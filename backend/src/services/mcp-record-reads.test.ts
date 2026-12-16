import { describe, it, expect } from "vitest";
import type { AuthUser } from "./auth";
import type { AuditInput } from "./audit";
import type { DocRead } from "./mcp-get-document";
import type { ModuleSwitches, PendingAction } from "./mcp-store";
import { WRITE_CATALOG, type CatalogRoute } from "./mcp-route-catalog";
import { bodyRefusal, confirmRouteAction, droppedRows, proposeRouteChange, typeFits, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import { companyListOpen, mayRead, RECORD_READ_BASE, RECORD_READS, resolveRead, specProblems, writesReadBy } from "./mcp-record-reads";
import { EXPORT_ROUTES, runGetExport } from "./mcp-get-export";
import GAPS from "../../scripts/mcp-write-gaps.json";

function staff(perms: string[], company = "HOUZS"): AuthUser {
  return { id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: perms, permissions_set: new Set(perms), page_access: {}, scm_l2_configured: false, company } as unknown as AuthUser;
}

const ALL_ON: ModuleSwitches = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }]));

type Calls = { writes: Array<{ method: string; path: string; body: unknown }>; reads: string[]; rows: PendingAction[]; audits: AuditInput[] };

function deps(user: AuthUser, calls: Calls, read: (path: string) => DocRead = () => ({ ok: true, status: 200, value: { id: 1, updated_at: "2026-12-16T00:00:00Z" } })): RouteWriteDeps {
  return {
    user,
    read: async (path) => {
      calls.reads.push(path);
      return read(path);
    },
    switches: async () => ({ master: true, modules: ALL_ON }),
    createPending: async (payload, summary) => {
      calls.rows.push({ id: `mcpx_${calls.rows.length + 1}`, kind: "route", payload, summary });
      return `mcpx_${calls.rows.length}`;
    },
    finish: async () => undefined,
    write: async (_id, method, path, body) => {
      calls.writes.push({ method, path, body });
      return { status: 200, body: { ok: true } };
    },
    audit: async (e) => {
      calls.audits.push(e);
    },
    now: () => 1_000_000,
    approvalsUrl: () => "https://erp.example.test/ai-connector?approvals=1",
  };
}

const newCalls = (): Calls => ({ writes: [], reads: [], rows: [], audits: [] });

const sample = (type: string): unknown => {
  const t = type.split("|").map((x) => x.trim()).find((x) => x !== "null") ?? "null";
  return t === "string" ? "ZZTEST" : t === "integer" || t === "number" ? 1 : t === "boolean" ? true : t === "object" ? {} : t === "array" ? [] : null;
};

const concrete = (path: string): string => path.split("/").map((s) => (s.startsWith(":") ? "101" : s)).join("/");

/** The routes this change opened: a reviewed before-reader under /api/record-reads, or catalogued body types. */
const OPENED: CatalogRoute[] = WRITE_CATALOG.filter((r) => r.tier !== "never" && ((r.before ?? "").startsWith(`${RECORD_READ_BASE}/`) || r.types !== undefined));

function bodyFor(r: CatalogRoute): Record<string, unknown> {
  const keys = r.requireKeys?.length ? r.requireKeys : (r.body ?? []).filter((k) => r.types?.[k] && !r.types[k].includes("array")).slice(0, 1);
  return Object.fromEntries(keys.map((k) => [k, sample(r.types?.[k] ?? "string")]));
}

const EVALUABLE = new Set(["requirePermission", "requireHouzsPerm", "requireAnyPermission", "requirePageAccess", "requireHrRead", "requireScmAccess", "scmAreaGuard"]);

describe("before-readers for writes with no GET of their own (owner 2026-12-16)", () => {
  it("every reader spec is plain identifiers, every reader is used, and every catalog before under /api/record-reads resolves", () => {
    expect(specProblems()).toEqual([]);
    for (const slug of Object.keys(RECORD_READS)) expect(writesReadBy(slug).length, slug).toBeGreaterThan(0);
    for (const r of WRITE_CATALOG.filter((x) => (x.before ?? "").startsWith(`${RECORD_READ_BASE}/`))) {
      const [slug, ...params] = (r.before ?? "").slice(RECORD_READ_BASE.length + 1).split("/");
      const spec = RECORD_READS[slug];
      expect(spec, `${r.method} ${r.path}`).toBeDefined();
      const names = r.path.split("/").filter((s) => s.startsWith(":")).map((s) => s.slice(1).replace(/\{.*\}$/, ""));
      for (const p of params) expect(names, `${r.method} ${r.path} -> ${r.before}`).toContain(p.slice(1));
      const values = "variants" in spec ? [Object.keys(spec.variants)[0], ...params.slice(1).map(() => "1")] : params.map(() => "1");
      expect(resolveRead(slug, values), `${r.method} ${r.path}`).not.toBeNull();
    }
    expect(resolveRead("planning-job", ["SO", "SO-1"])?.target.table).toBe("mfg_sales_orders");
    expect(resolveRead("planning-job", ["xx", "1"])).toBeNull();
    expect(resolveRead("no-such-reader", ["1"])).toBeNull();
  });

  it("a reader opens only for someone who passes a write's own gates, plus the permission its handlers check", () => {
    const gated = Object.keys(RECORD_READS).find((s) => writesReadBy(s).every((w) => w.gates.some((g) => EVALUABLE.has(g.kind))) && !("perm" in RECORD_READS[s]));
    expect(gated).toBeDefined();
    expect(mayRead(staff(["*"]), gated as string, [])).toBe(true);
    expect(mayRead(staff([]), gated as string, [])).toBe(false);
    expect(mayRead(staff(["hr.employees.read"]), "hr-employees", ["hr.employees.manage"])).toBe(false);
    expect(mayRead(staff(["hr.employees.read", "hr.employees.manage"]), "hr-employees", ["hr.employees.manage"])).toBe(true);
  });

  it("a notice's company list: empty is every company, else one of the person's", () => {
    expect(companyListOpen(null, [1])).toBe(true);
    expect(companyListOpen("[]", [1])).toBe(true);
    expect(companyListOpen("[2]", [1])).toBe(false);
    expect(companyListOpen("[1,2]", [1])).toBe(true);
    expect(companyListOpen("not json", [1])).toBe(false);
  });
});

describe("closed gaps: body types, full-replace keys and input lists (owner 2026-12-16)", () => {
  it("every catalogued type, required key and input list names a body key", () => {
    for (const r of WRITE_CATALOG) {
      const body = r.body ?? [];
      for (const k of [...Object.keys(r.types ?? {}), ...(r.requireKeys ?? []), ...(r.inputLists ?? [])]) expect(body, `${r.method} ${r.path}: ${k}`).toContain(k);
      for (const t of Object.values(r.types ?? {})) for (const x of t.split("|")) expect(["string", "number", "integer", "boolean", "array", "object", "null"], `${r.method} ${r.path}`).toContain(x.trim());
    }
  });

  it("types refuse a wrong value, requireKeys refuses a partial full-replace, inputLists lets an argument list through", () => {
    expect(typeFits("string|null", null)).toBe(true);
    expect(typeFits("integer", 1.5)).toBe(false);
    expect(typeFits("number", "12")).toBe(false);
    const route = { method: "PATCH", path: "/api/x/:id", module: "other", gates: [], body: ["a", "b", "ids"], before: "/api/x/:id", audit: "none", tier: "normal", reason: "", file: "", types: { a: "integer", b: "string", ids: "array" }, requireKeys: ["a", "b"], inputLists: ["ids"] } as CatalogRoute;
    expect(bodyRefusal(route, { a: "1", b: "x" })).toMatch(/a must be integer/);
    expect(bodyRefusal(route, { a: 1 })).toMatch(/missing b/);
    expect(bodyRefusal(route, { a: 1, b: "x", ids: [1, 2] })).toBeNull();
    expect(droppedRows(route, {}, { ids: [1, 2] })).toBeNull();
    expect(droppedRows({ ...route, inputLists: [] }, {}, { ids: [1, 2] })).toMatch(/may send a list only/);
  });

  it("the gaps file lists only what is left, each with why", () => {
    const left = Object.keys((GAPS as { routes: Record<string, string> }).routes);
    expect(left.length).toBeLessThanOrEqual(10);
    for (const k of left) expect(((GAPS as { routes: Record<string, string> }).routes[k] ?? "").length, k).toBeGreaterThan(20);
  });
});

describe("every opened route: propose writes nothing, a missing permission and another company are refused, confirm runs the route once", () => {
  it.each(OPENED.map((r) => [`${r.method} ${r.path}`, r] as const))("%s", async (_k, r) => {
    const path = concrete(r.path);
    const body = bodyFor(r);
    const calls = newCalls();
    const out = await proposeRouteChange(deps(staff(["*"]), calls), { method: r.method, path, body, company: "HOUZS", beforePath: null, title: null });
    if (out.isError) {
      expect(out.note, `${r.method} ${r.path}: ${out.text}`).toMatch(/^(body refused|review refused|would drop rows|recipient unread)$/);
      return;
    }
    expect(calls.writes).toEqual([]);
    expect(calls.rows).toHaveLength(1);
    if (path.includes("/101")) expect(calls.reads.length).toBeGreaterThan(0);

    if (r.gates.some((g) => EVALUABLE.has(g.kind))) {
      const denied = await proposeRouteChange(deps(staff([]), newCalls()), { method: r.method, path, body, company: "HOUZS", beforePath: null, title: null });
      expect(denied.isError).toBe(true);
    }
    if (path.includes("/101")) {
      const other = await proposeRouteChange(deps(staff(["*"]), newCalls(), () => ({ ok: false, status: 404, message: "not found", note: "404" })), { method: r.method, path, body, company: "2990", beforePath: null, title: null });
      expect(other.isError).toBe(true);
      expect(other.text).toMatch(/could not be read as you/);
    }

    const row = calls.rows[0];
    if (String(row.payload.tier) === "high") {
      const outside = await confirmRouteAction(deps(staff(["*"]), calls), row, "zztest-client", false);
      expect(outside.isError).toBe(true);
      expect(calls.writes).toEqual([]);
    }
    const run = await confirmRouteAction(deps(staff(["*"]), calls), row, "zztest-client", true, "JVBERi0=");
    expect(run.isError, run.text).toBe(false);
    expect(calls.writes.length).toBe(1);
    expect(calls.writes[0]).toMatchObject({ method: r.method, path });
    expect(calls.audits.some((a) => a.action === "ai_connector.write" && (a.meta as { via?: string }).via !== undefined)).toBe(true);
  });
});

describe("get_export: the ERP's own downloads, as the person", () => {
  const file = (status: number) => async (_p: string) => ({ status, contentType: "text/csv", disposition: 'attachment; filename="zztest.csv"', body: new TextEncoder().encode("a,b\n1,2\n") });

  it("serves a listed download with its own filters only", async () => {
    const seen: string[] = [];
    const ok = await runGetExport(async (p) => {
      seen.push(p);
      return file(200)(p);
    }, "/api/sales/entries/export", { status: "DRAFT" }, 1);
    expect(ok.isError).toBe(false);
    expect(seen).toEqual(["/api/sales/entries/export?status=DRAFT"]);
    expect(ok.attached).toHaveLength(1);
    expect((await runGetExport(file(200), "/api/sales/entries/export", { evil: "1" }, 1)).text).toMatch(/not a filter/);
  });

  it("refuses anything not listed, a blocked prefix, and passes on the ERP's refusal", async () => {
    expect((await runGetExport(file(200), "/api/scm/mfg-sales-orders", {}, 1)).status).toBe(404);
    expect((await runGetExport(file(200), "/api/mail-center/threads", {}, 1)).status).toBe(400);
    expect((await runGetExport(file(403), "/api/memos/1/file", {}, 1)).text).toMatch(/Not available to your role/);
    expect(EXPORT_ROUTES.length).toBe(11);
  });
});
