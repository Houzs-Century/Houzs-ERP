import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import type { Env } from "../types";
import recordReads from "../routes/mcpRecordReads";
import { MCP_INNER_HEADER, mcpInnerSecret } from "./mcp-inner";
import type { AuthUser } from "./auth";
import type { AuditInput } from "./audit";
import type { DocRead } from "./mcp-get-document";
import type { ModuleSwitches, PendingAction } from "./mcp-store";
import { WRITE_CATALOG, type CatalogRoute } from "./mcp-route-catalog";
import { bodyRefusal, confirmRouteAction, droppedRows, proposeRouteChange, typeFits, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import { companyListOpen, mayRead, RECORD_READ_BASE, RECORD_READS, resolveRead, rowInScope, specProblems, writesReadBy, type ReadTarget, type RowScopeDeps } from "./mcp-record-reads";
import { EXPORT_ROUTES, runGetExport } from "./mcp-get-export";
import GAPS from "../../scripts/mcp-write-gaps.json";

function staff(perms: string[], company = "HOUZS", over: Partial<AuthUser> = {}): AuthUser {
  return { id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: perms, permissions_set: new Set(perms), page_access: {}, scm_l2_configured: false, company, position_id: null, position_name: null, ...over } as unknown as AuthUser;
}

const ALL_ON: ModuleSwitches = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }]));

type Calls = { writes: Array<{ method: string; path: string; body: unknown }>; reads: string[]; rows: PendingAction[]; audits: AuditInput[] };

function deps(user: AuthUser, calls: Calls, read: (path: string) => DocRead = () => ({ ok: true, status: 200, value: { id: 1, remark: "ZZTEST", updated_at: "2026-12-16T00:00:00Z", base_model: "ZZTEST", line_key: "rental", ticked_by: "ZZTEST", code: "ZZTEST", pv_number: "ZZTEST" } })): RouteWriteDeps {
  return {
    user,
    read: async (path) => {
      calls.reads.push(path);
      return read(path);
    },
    switches: async () => ({ master: true, modules: ALL_ON }),
    twin: async () => ({ state: "none" }), createPending: async (payload, summary) => {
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
    expect(droppedRows({ ...route, inputLists: [] }, {}, { ids: [1, 2] })).toMatch(/cannot send a list for this action/);
  });

  it("the gaps file lists only what is left, each with why", () => {
    const left = Object.keys((GAPS as { routes: Record<string, string> }).routes);
    /* Rose from 8 to 30 on 2026-12-22: the owner opened the account, PIN and message actions, and 22 of them have
       no single-record page the AI can read first, so each is listed here with that reason. 35 since #6834: five that were counted as working had the ERP's reply
       listed as their fields, so they never worked; they are now listed instead of hidden. 28 since the owner's field rules of 2026-12-25 gave seven of them a page to read first. */
    expect(left.length).toBeLessThanOrEqual(28);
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
      expect(out.note, `${r.method} ${r.path}: ${out.text}`).toMatch(/^(body refused|review refused|would drop rows|recipient unread|setting not allowlisted|company account refused|dead end)$/);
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

const readable = (slug: string, u: AuthUser): boolean => {
  const spec = RECORD_READS[slug];
  const target: ReadTarget = "variants" in spec ? Object.values(spec.variants)[0] : spec;
  const perm = [...(spec.perm ?? []), ...("variants" in spec ? target.perm ?? [] : [])];
  return mayRead(u, slug, perm, target.check);
};

describe("a record read is no wider than the screens (review 2026-12-16)", () => {
  it("a person with no permission opens no reader, except their own layouts and their own memos", () => {
    const open = Object.keys(RECORD_READS).filter((slug) => readable(slug, staff([])));
    for (const slug of open) {
      const spec = RECORD_READS[slug] as ReadTarget;
      expect(spec.scope === "owner" || spec.selfOr !== undefined, slug).toBe(true);
    }
  });

  it("the checks the write handlers make in their own code are made by the reader too", () => {
    const scm = ["scm.access"];
    expect(readable("hr-leave-requests", staff(["hr.employees.read"]))).toBe(false);
    expect(readable("hr-leave-requests", staff(["hr.leave.approve"]))).toBe(true);
    expect(readable("hr-ot-claims", staff(["hr.leave.approve"]))).toBe(false);
    expect(readable("hr-ot-claims", staff(["hr.ot.confirm"]))).toBe(true);
    expect(readable("hr-punch-corrections", staff(["hr.ot.confirm"]))).toBe(false);
    expect(readable("hr-punch-corrections", staff(["hr.punch.approve"]))).toBe(true);
    for (const slug of ["hr-item-kpi", "hr-override-levels", "hr-salesperson-profiles"]) {
      expect(readable(slug, staff(scm)), slug).toBe(false);
      expect(readable(slug, staff([...scm, "scm.hr.read"])), slug).toBe(false);
      expect(readable(slug, staff([...scm, "scm.hr.manage"])), slug).toBe(true);
    }
    expect(readable("announcements", staff([]))).toBe(false);
    expect(readable("announcements", staff(["announcements.write"]))).toBe(true);
    expect(readable("project-finance-lines", staff(["projects.write"], "HOUZS", { position_id: 4, position_name: "ZZTEST Clerk" }))).toBe(false);
    expect(readable("project-finance-lines", staff(["projects.write", "projects.finance.view"], "HOUZS", { position_id: 4, position_name: "ZZTEST Clerk" }))).toBe(true);
    expect(readable("accounts", staff([...scm, "scm.finance.accounting"]))).toBe(false);
    expect(readable("currencies", staff(scm))).toBe(false);
    expect(readable("currencies", staff([...scm, "scm.currency.manage"]))).toBe(true);
  });

  it("a gate the reader does not know refuses, unless the person holds everything", () => {
    expect(readable("table-layouts-2", staff(["settings.manage"]))).toBe(false);
    expect(readable("table-layouts-2", staff(["*"]))).toBe(true);
  });

  it("a key kept as before: it must be sent and must not change", () => {
    const route = WRITE_CATALOG.find((r) => r.method === "PATCH" && r.path === "/api/hr/employees/:id") as CatalogRoute;
    expect(route.keepAsBefore).toEqual({ userId: "user_id" });
    expect(route.body).toContain("userId");
    expect(droppedRows(route, { id: 1, user_id: 42 }, { userId: 42 })).toBeNull();
    expect(droppedRows(route, { id: 1, user_id: 42 }, { userId: 43 })).toMatch(/userId must stay as it is/);
    expect(droppedRows(route, { id: 1, user_id: 42 }, {})).toMatch(/userId must stay as it is/);
    expect(droppedRows(route, { id: 1, user_id: null }, { userId: null })).toBeNull();
    expect(droppedRows(route, { id: 1 }, { userId: null })).toMatch(/could not be read/);
  });

  it("no permission change, bank account or file unlink is offered", () => {
    const keys = (m: string, p: string) => WRITE_CATALOG.find((r) => r.method === m && r.path === p)?.body ?? [];
    expect(keys("PATCH", "/api/projects/checklist/:itemId")).not.toContain("required_perm");
    expect(keys("PATCH", "/api/projects/checklist-templates/items/:itemId")).not.toContain("role_label");
    expect(keys("POST", "/api/scm/payment-requests").filter((k) => /bank/i.test(k))).toEqual([]);
    expect(keys("PATCH", "/api/fleet-maintenance/work-orders/:woId").filter((k) => /Refs$/.test(k))).toEqual([]);
    const checklist = WRITE_CATALOG.find((r) => r.method === "PATCH" && r.path === "/api/projects/checklist/:itemId") as CatalogRoute;
    expect(bodyRefusal({ ...checklist, body: [...(checklist.body ?? []), "required_perm"] }, { required_perm: "projects.manage" })).not.toBeNull();
    for (const p of ["/api/scm/delivery-returns", "/api/scm/delivery-returns/:id/items"]) expect(WRITE_CATALOG.find((r) => r.method === "POST" && r.path === p)?.tier, p).toBe("high");
  });
});

type FakeRow = Record<string, unknown>;
function readApp(user: AuthUser, rows: FakeRow[], vars: Record<string, string> = {}) {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", async (c, next) => {
    c.set("user", user);
    c.set("companyId", 1);
    await next();
  });
  app.route("/api/record-reads", recordReads);
  const sql: string[] = [];
  const env = {
    ...vars,
    DB: {
      prepare: (q: string) => {
        sql.push(q);
        return { bind: () => ({ all: async () => ({ results: rows }), first: async () => rows[0] ?? null }) };
      },
    },
  };
  return { get: (path: string, inner = true) => app.request(path, { headers: inner ? { [MCP_INNER_HEADER]: mcpInnerSecret() } : {} }, env), sql };
}

describe("GET /api/record-reads itself (review 2026-12-16)", () => {
  const LINE = { id: 7, company_id: 1, description: "ZZTEST line", amount_sen: 1000, unit_cost_sen: 600, margin_sen: 400 };

  it("answers only the AI Connector's own inner call, not a browser session", async () => {
    const res = await readApp(staff(["*"]), [LINE]).get("/api/record-reads/project-finance-lines/7", false);
    expect(res.status).toBe(403);
  });

  it("refuses a person with no permission, and one the finance screen hides money from", async () => {
    expect((await readApp(staff([]), [LINE]).get("/api/record-reads/project-finance-lines/7")).status).toBe(403);
    const hidden = staff(["projects.write"], "HOUZS", { position_id: 4, position_name: "ZZTEST Clerk" });
    expect((await readApp(hidden, [LINE]).get("/api/record-reads/project-finance-lines/7")).status).toBe(403);
    expect((await readApp(staff(["projects.write"]), [LINE]).get("/api/record-reads/project-finance-lines/7")).status).toBe(403);
  });

  it("reads in the active company, and strips cost and margin while cost display is off", async () => {
    const finance = staff(["projects.write", "projects.finance.view"]);
    const off = readApp(finance, [LINE], { COSTING_DISPLAY_ENABLED: "false" });
    const res = await off.get("/api/record-reads/project-finance-lines/7");
    expect(res.status).toBe(200);
    const row = (await res.json()) as FakeRow;
    expect(row.description).toBe("ZZTEST line");
    expect(row.unit_cost_sen).toBe("hidden (no access)");
    expect(row.margin_sen).toBe("hidden (no access)");
    expect(off.sql[0]).toMatch(/company_id = 1/);
    const on = await readApp(finance, [LINE]).get("/api/record-reads/project-finance-lines/7");
    expect(((await on.json()) as FakeRow).margin_sen).toBe(400);
  });

  it("a memo opens only to its author or a memo manager", async () => {
    const memo = { id: 3, created_by: 77, title: "ZZTEST memo" };
    expect((await readApp(staff([]), [memo]).get("/api/record-reads/memos/3")).status).toBe(404);
    expect((await readApp(staff([], "HOUZS", { id: 77 }), [memo]).get("/api/record-reads/memos/3")).status).toBe(200);
    expect((await readApp(staff(["memos.manage"]), [memo]).get("/api/record-reads/memos/3")).status).toBe(200);
  });
});

describe("a record read keeps to the rows the screen's list shows (re-review 2026-12-16)", () => {
  const deps = (over: Partial<RowScopeDeps> = {}): RowScopeDeps => ({
    salesScopeIds: async () => null,
    projectVia: async () => 5,
    crewedOn: async () => false,
    ...over,
  });
  const spec = (slug: string) => RECORD_READS[slug] as ReadTarget;

  it("an overtime approver pinned to some employees reads only their claims", async () => {
    const scope = spec("hr-ot-claims").rowScope;
    expect(scope).toEqual({ kind: "confirmerEmployees", col: "employee_id" });
    const pinned = staff(["hr.ot.confirm"], "HOUZS", { id: 82 });
    expect(await rowInScope(pinned, scope, { employee_id: 6 }, deps())).toBe(true);
    expect(await rowInScope(pinned, scope, { employee_id: 7 }, deps())).toBe(false);
    expect(await rowInScope(staff(["hr.ot.confirm"]), scope, { employee_id: 7 }, deps())).toBe(true);
  });

  it("a salesperson reads only their team's quotes", async () => {
    const scope = spec("quotes").rowScope;
    expect(scope).toEqual({ kind: "salesCreator", col: "created_by" });
    const team = deps({ salesScopeIds: async () => ["st-me"] });
    expect(await rowInScope(staff(["scm.access"]), scope, { created_by: "st-me" }, team)).toBe(true);
    expect(await rowInScope(staff(["scm.access"]), scope, { created_by: "st-other" }, team)).toBe(false);
    expect(await rowInScope(staff(["scm.access"]), scope, { created_by: "st-other" }, deps())).toBe(true);
    expect(await rowInScope(staff(["*"]), scope, { created_by: "st-other" }, team)).toBe(true);
  });

  it("a crew member reads only the events they are crewed on; others are not crew-scoped", async () => {
    const crew = staff(["projects.checklist.tick"], "HOUZS", { position_name: "Helper" });
    const item = spec("project-checklist").rowScope;
    expect(await rowInScope(crew, item, { project_id: 5 }, deps({ crewedOn: async (p) => p === 5 }))).toBe(true);
    expect(await rowInScope(crew, item, { project_id: 6 }, deps({ crewedOn: async (p) => p === 5 }))).toBe(false);
    expect(await rowInScope(staff(["projects.write"], "HOUZS", { position_name: "Helper" }), item, { project_id: 6 }, deps())).toBe(true);
    const att = spec("project-checklist-attachments").rowScope;
    expect(att?.via).toEqual({ table: "project_checklist", fk: "project_id" });
    expect(await rowInScope(crew, att, { item_id: 11 }, deps({ projectVia: async () => 5, crewedOn: async (p) => p === 5 }))).toBe(true);
    expect(await rowInScope(crew, att, { item_id: 12 }, deps({ projectVia: async () => null, crewedOn: async () => true }))).toBe(false);
  });

  it("the route refuses an overtime claim outside a pinned approver's employees", async () => {
    const pinned = staff(["hr.ot.confirm"], "HOUZS", { id: 82 });
    expect((await readApp(pinned, [{ id: 1, company_id: 1, employee_id: 7 }]).get("/api/record-reads/hr-ot-claims/1")).status).toBe(404);
    expect((await readApp(pinned, [{ id: 1, company_id: 1, employee_id: 6 }]).get("/api/record-reads/hr-ot-claims/1")).status).toBe(200);
  });

  it("a new employee is not linked to a login through the AI", () => {
    const create = WRITE_CATALOG.find((r) => r.method === "POST" && r.path === "/api/hr/employees") as CatalogRoute;
    expect(create.body).not.toContain("userId");
    expect(bodyRefusal(create, { userId: 5 })).not.toBeNull();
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
