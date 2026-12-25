import { describe, it, expect } from "vitest";
import type { AuthUser } from "./auth";
import type { AuditInput } from "./audit";
import type { DocRead } from "./mcp-get-document";
import type { ModuleSwitches, PendingAction } from "./mcp-store";
import { admitMcpWrite, armAction, ROUTE_KIND } from "./mcp-inner";
import { beforePathFor, DELETE_REASON, DELETE_WORDS, isDeleteAction, matchRoute, routeClosed, routeWritable, WRITE_CATALOG, type CatalogRoute } from "./mcp-route-catalog";
import { bodyRefusal, confirmRouteAction, filedForApproval, gatesPass, MAX_SHOWN_CHARS, needsErpApproval, paramRefusal, pathRefusal, proposeRouteChange, staleFields, staleFingerprint, switchRefusal, waivesRowChecks, tooLargeToShow, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import { routeToolVisible, ROUTE_TOOLS, runRouteTool } from "./mcp-route-tools";
import { notDelegableReason } from "./mcp-delegation";
import { prepareRows, type ProposeOne } from "./mcp-bulk";
import { approvalView } from "./mcp-approvals";
import { removalCard } from "./mcp-route-removal";
import { READ_EXTRA_TOOLS } from "./mcp-read-extra";
import { MCP_TOOLS } from "../routes/mcp";

function user(perms: string[], pageAccess: Record<string, string> = {}): AuthUser {
  return { id: 9, email: "staff@houzs.test", name: "Staff", status: "active", position_name: "Service", permissions: perms, permissions_set: new Set(perms), page_access: pageAccess, scm_l2_configured: true } as unknown as AuthUser;
}

const ALL_ON: ModuleSwitches = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }]));

type Harness = { deps: RouteWriteDeps; rows: Map<string, PendingAction>; writes: { method: string; path: string; body: unknown; company: string | null }[]; audits: AuditInput[]; finished: Record<string, string> };

function harness(opts: { user?: AuthUser; modules?: ModuleSwitches; master?: boolean; docs?: Record<string, unknown>; writeStatus?: number }): Harness {
  const rows = new Map<string, PendingAction>();
  const writes: Harness["writes"] = [];
  const audits: AuditInput[] = [];
  const finished: Record<string, string> = {};
  const docs = { ...(opts.docs ?? {}) };
  let n = 0;
  const deps: RouteWriteDeps = {
    user: opts.user ?? user(["service_cases.write"]),
    read: async (path): Promise<DocRead> => (Object.prototype.hasOwnProperty.call(docs, path) ? { ok: true, status: 200, value: docs[path] } : { ok: false, status: 404, message: "Not found", note: "not found" }),
    switches: async () => ({ master: opts.master ?? true, modules: opts.modules ?? ALL_ON }),
    twin: async () => ({ state: "none" }), createPending: async (payload, summary) => {
      const id = `mcpx_${++n}`;
      rows.set(id, { id, kind: "route", payload, summary });
      return id;
    },
    finish: async (id, outcome) => {
      finished[id] = outcome;
    },
    write: async (_actionId, method, path, body, company) => {
      writes.push({ method, path, body, company });
      if (path === "/api/assr/42") docs["/api/assr/42"] = { case: { id: 42, priority: "high" } };
      return { status: opts.writeStatus ?? 200, body: { ok: true } };
    },
    audit: async (e) => {
      audits.push(e);
    },
    now: () => 1_000_000,
    approvalsUrl: () => "https://erp.example.com/ai-connector?approvals=1",
  };
  return { deps, rows, writes, audits, finished };
}

const idOf = (text: string): string => (JSON.parse(text) as { confirmationId: string }).confirmationId;
const CASE = { "/api/assr/42": { case: { id: 42, priority: "normal" } } };

describe("write catalog", () => {
  it("lists every write route once, each with a tier and, for never, a reason", () => {
    expect(WRITE_CATALOG.length).toBeGreaterThan(1000);
    const keys = WRITE_CATALOG.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const r of WRITE_CATALOG) {
      expect(["normal", "high", "never"]).toContain(r.tier);
      if (r.tier === "never") expect(r.reason.length).toBeGreaterThan(5);
    }
  });

  it("keeps sign-in, the connector's own switches and webhooks out of reach", () => {
    for (const [m, p] of [["POST", "/api/auth/login"], ["POST", "/api/mcp-admin/admin/actions"], ["POST", "/api/mcp-admin/admin/modules"], ["POST", "/api/users/7/impersonate"], ["POST", "/api/chat-callback"]]) {
      expect(routeWritable(m, p)).toBe(false);
    }
    expect(routeWritable("PATCH", "/api/assr/42")).toBe(true);
  });

  it("matches a concrete path to its route, literal segments first, and builds the before-read", () => {
    const hit = matchRoute("PATCH", "/api/scm/mfg-sales-orders/HC-SO-2612-001");
    expect(hit?.route.path).toBe("/api/scm/mfg-sales-orders/:docNo");
    expect(hit && beforePathFor(hit.route, hit.params)).toBe("/api/scm/mfg-sales-orders/HC-SO-2612-001");
    expect(matchRoute("PATCH", "/api/assr/abc")?.route.path).not.toBe("/api/assr/:id{[0-9]+}");
  });
});

describe("the armed door for a route write", () => {
  it("admits exactly the armed method + path once, and never a never-tier route", () => {
    armAction("mcpx_r1", ROUTE_KIND, "tok", "PATCH", "/api/assr/42", 0);
    expect(admitMcpWrite({ method: "POST", path: "/api/assr/42", actionId: "mcpx_r1", tokenId: "tok", now: 1 })).toBe(false);
    armAction("mcpx_r2", ROUTE_KIND, "tok", "PATCH", "/api/assr/42", 0);
    expect(admitMcpWrite({ method: "PATCH", path: "/api/assr/42", actionId: "mcpx_r2", tokenId: "tok", now: 1 })).toBe(true);
    expect(admitMcpWrite({ method: "PATCH", path: "/api/assr/42", actionId: "mcpx_r2", tokenId: "tok", now: 1 })).toBe(false);
    armAction("mcpx_r3", ROUTE_KIND, "tok", "POST", "/api/mcp-admin/admin/actions", 0);
    expect(admitMcpWrite({ method: "POST", path: "/api/mcp-admin/admin/actions", actionId: "mcpx_r3", tokenId: "tok", now: 1 })).toBe(false);
  });
});

describe("propose_change and confirm_action, per tier", () => {
  it("normal: one confirm writes once, as the person, and writes one audit row with only the fields' before / after, via and confirmationId", async () => {
    const h = harness({ docs: CASE });
    const p = await proposeRouteChange(h.deps, { method: "PATCH", path: "/api/assr/42", body: { priority: "high" }, company: "HOUZS", beforePath: null, title: null });
    expect(p.isError).toBe(false);
    expect(p.text).toContain("Priority: normal -> high");
    expect(h.writes).toHaveLength(0);
    const id = idOf(p.text);
    const c = await confirmRouteAction(h.deps, h.rows.get(id) as PendingAction, "client-1", false);
    expect(c.isError).toBe(false);
    expect(h.writes).toEqual([{ method: "PATCH", path: "/api/assr/42", body: { priority: "high" }, company: "HOUZS" }]);
    expect(h.audits).toHaveLength(1);
    const meta = h.audits[0].meta as Record<string, unknown>;
    expect(h.audits[0].actorId).toBe(9);
    expect(meta.via).toBe("ai-connector");
    expect(meta.confirmationId).toBe(id);
    expect(meta.changes).toEqual([{ field: "priority", from: "normal", to: "high" }]);
    expect(meta).not.toHaveProperty("before");
    expect(meta).not.toHaveProperty("after");
    expect(h.finished[id]).toBe("done");
  });

  it("high (owner decision 2026-12-14): confirm_action only files it for the ERP approval list; a chat confirm never runs it; only the ERP approval does", async () => {
    const reopen = WRITE_CATALOG.find((r) => r.method === "POST" && r.path === "/api/assr/:id/reopen");
    expect(reopen?.tier).toBe("high");
    const h = harness({ docs: CASE });
    const p = await proposeRouteChange(h.deps, { method: "POST", path: "/api/assr/42/reopen", body: {}, company: null, beforePath: null, title: null });
    expect(p.isError).toBe(false);
    expect(p.text).toContain("send it to your approval list");
    const id = idOf(p.text);
    const row = h.rows.get(id) as PendingAction;
    expect(needsErpApproval(row)).toBe(true);
    const filed = JSON.parse(filedForApproval(h.deps, row).text) as Record<string, unknown>;
    expect(filed).toMatchObject({ highRisk: true, done: false, approvalList: "https://erp.example.com/ai-connector?approvals=1" });
    expect(JSON.stringify(filed)).not.toMatch(/mcpx_/);
    const chat = await confirmRouteAction(h.deps, row, "client-1", false);
    expect(chat.isError).toBe(true);
    expect(h.writes).toHaveLength(0);
    expect((h.audits[0].meta as Record<string, unknown>).reason).toBe("high risk outside the ERP approval");
    const h2 = harness({ docs: CASE });
    const p2 = await proposeRouteChange(h2.deps, { method: "POST", path: "/api/assr/42/reopen", body: {}, company: null, beforePath: null, title: null });
    const ok = await confirmRouteAction(h2.deps, h2.rows.get(idOf(p2.text)) as PendingAction, "erp-approval", true);
    expect(ok.isError).toBe(false);
    expect(h2.writes).toHaveLength(1);
    expect(h2.audits[0].summary).toContain("approved by the person in the ERP");
    expect((h2.audits[0].meta as Record<string, unknown>).via).toBe("ai-connector");
  });

  it("a record changed since the proposal is refused at confirm (409) and the refusal is audited", async () => {
    const h = harness({ docs: { ...CASE } });
    const p = await proposeRouteChange(h.deps, { method: "PATCH", path: "/api/assr/42", body: { priority: "high" }, company: null, beforePath: null, title: null });
    await h.deps.write("x", "PATCH", "/api/assr/42", {}, null);
    h.writes.length = 0;
    const c = await confirmRouteAction(h.deps, h.rows.get(idOf(p.text)) as PendingAction, "client-1", false);
    expect(c.status).toBe(409);
    expect(c.text).toContain("changed since this was proposed (priority)");
    expect(h.writes).toHaveLength(0);
    expect(h.audits[0].action).toBe("ai_connector.write_refused");
    expect(staleFields(staleFingerprint({ a: 1, updated_at: "t1" }, { a: 2 }), staleFingerprint({ a: 1, updated_at: "t2" }, { a: 2 }))).toEqual(["updated_at"]);
  });

  it("values are shown in full; a value too long to show is refused", async () => {
    const h = harness({ docs: CASE });
    const long = "x".repeat(MAX_SHOWN_CHARS - 1);
    const p = await proposeRouteChange(h.deps, { method: "PATCH", path: "/api/assr/42", body: { priority: long }, company: null, beforePath: null, title: null });
    expect(p.text).toContain(long);
    expect(tooLargeToShow(null, { priority: "y".repeat(MAX_SHOWN_CHARS + 1) })).toBe("priority");
    expect(tooLargeToShow(null, { nested: { deep: ["a", { b: 1 }] } })).toBeNull();
    const big = await proposeRouteChange(h.deps, { method: "PATCH", path: "/api/assr/42", body: { priority: "y".repeat(MAX_SHOWN_CHARS + 1) }, company: null, beforePath: null, title: null });
    expect(big.isError).toBe(true);
    expect(big.status).toBe(413);
  });

  it("paths and path params carry no %, #, ?, dot segments or dots in an id", async () => {
    for (const bad of ["/api/assr/%34%32", "/api/assr/42#x", "/api/assr/42?x=1", "/api/assr/../users/1", "/api/assr/./42"]) expect(pathRefusal(bad), bad).not.toBeNull();
    expect(pathRefusal("/api/scm/mfg-sales-orders/HC-SO-2612-001")).toBeNull();
    expect(paramRefusal({ docNo: "HC-SO.1" })).not.toBeNull();
    expect(paramRefusal({ docNo: "HC-SO-2612-001" })).toBeNull();
    const h = harness({ docs: CASE });
    expect((await proposeRouteChange(h.deps, { method: "PATCH", path: "/api/assr/%34%32", body: { priority: "high" }, company: null, beforePath: null, title: null })).isError).toBe(true);
  });

  it("owner review 2026-12-14: sign-ins and a person's own PIN stay never; the accounts the owner opened 2026-12-22 are high with his own Approve", () => {
    for (const [m, p] of [["POST", "/api/pos/exchange-web-session"], ["POST", "/api/pos/set-pin"], ["POST", "/api/pos/verify-pin"], ["POST", "/api/users/7/totp/disable"], ["POST", "/api/users/7/impersonate"], ["POST", "/api/auth/accept-invite"], ["POST", "/api/pos/pin-login"], ["POST", "/api/users/7/reset-password"], ["POST", "/api/pos-admin/cashiers/3/pin"]]) {
      expect(matchRoute(m, p)?.route.tier, `${m} ${p}`).toBe("never");
    }
    for (const [m, p] of [["PATCH", "/api/users/7"], ["PATCH", "/api/roles/3"], ["POST", "/api/roles"], ["PATCH", "/api/roles/3/page-access"], ["PUT", "/api/branding"], ["POST", "/api/pos-admin/cashiers"]]) {
      const r = matchRoute(m, p)?.route;
      expect([r?.tier, r?.opened], `${m} ${p} (opened by name, owner 2026-12-22)`).toEqual(["high", true]);
    }
    expect(matchRoute("POST", "/api/pos-admin/cashiers")?.route.typed?.key, "the PIN is typed by the person on the approval card").toBe("pin");
    for (const [m, p] of [["POST", "/api/assr/bulk/assign"], ["POST", "/api/scm/mfg-products/batch-import"], ["POST", "/api/mail-center/mail-host/requests/r1/approve"], ["POST", "/api/pos-admin/backup/import"], ["POST", "/api/hr/penalties/5/approve"]]) {
      expect(matchRoute(m, p)?.route.tier, `${m} ${p}`).toBe("high");
    }
  });

  it("a password, PIN or token key is never sent, whatever the route reads", () => {
    const route = matchRoute("PATCH", "/api/assr/42")?.route;
    if (!route) throw new Error("route missing");
    expect(bodyRefusal({ ...route, body: ["password"] }, { password: "x" })).toMatch(/passwords, PINs, tokens/);
    expect(bodyRefusal({ ...route, body: ["new_pin"] }, { new_pin: "1234" })).toMatch(/passwords, PINs, tokens/);
  });

  it("never: refused at propose, nothing stored", async () => {
    const h = harness({ user: user(["*"]) });
    const p = await proposeRouteChange(h.deps, { method: "POST", path: "/api/auth/login", body: {}, company: null, beforePath: null, title: null });
    expect(p.isError).toBe(true);
    expect(p.text).toMatch(/never/);
    expect(h.rows.size).toBe(0);
  });

  it("a body key the route does not read is refused, and so is a company in the body", async () => {
    const h = harness({ docs: CASE });
    const p = await proposeRouteChange(h.deps, { method: "PATCH", path: "/api/assr/42", body: { priority: "high", not_a_field: true }, company: null, beforePath: null, title: null });
    expect(p.isError).toBe(true);
    expect(p.text).toContain("does not read not_a_field");
    const route = matchRoute("PATCH", "/api/assr/42")?.route;
    expect(route && bodyRefusal(route, { company_id: 2 })).toMatch(/company comes from your session/);
  });

  it("a missing permission is refused before anything is stored", async () => {
    const h = harness({ user: user(["service_cases.read"]), docs: CASE });
    const p = await proposeRouteChange(h.deps, { method: "PATCH", path: "/api/assr/42", body: { priority: "high" }, company: null, beforePath: null, title: null });
    expect(p.isError).toBe(true);
    expect(p.text).toMatch(/the permission ".+" \(Service Cases\)/);
    expect(h.rows.size).toBe(0);
    expect(gatesPass(user(["*"]), [{ kind: "requirePermission", args: ["x"] }], "PATCH")).toEqual({ ok: true });
  });

  it("a switch off refuses: master, module, and the module's high-risk switch for a high-tier write", async () => {
    const route = matchRoute("PATCH", "/api/assr/42")?.route;
    const high = matchRoute("POST", "/api/assr/42/reopen")?.route;
    if (!route || !high) throw new Error("routes missing");
    expect(switchRefusal(route, false, ALL_ON)).toMatch(/switched off/);
    expect(switchRefusal(route, true, { ...ALL_ON, "service-cases": { on: false, high: false } })).toMatch(/switched off/);
    expect(switchRefusal(high, true, { ...ALL_ON, "service-cases": { on: true, high: false } })).toMatch(/High-risk/);
    expect(switchRefusal(route, true, { ...ALL_ON, "service-cases": { on: true, high: false } })).toBeNull();
    const h = harness({ docs: CASE, modules: { ...ALL_ON, "service-cases": { on: false, high: false } } });
    const p = await proposeRouteChange(h.deps, { method: "PATCH", path: "/api/assr/42", body: { priority: "high" }, company: null, beforePath: null, title: null });
    expect(p.isError).toBe(true);
    expect(h.rows.size).toBe(0);
  });

  it("a switch turned off between propose and confirm stops the write", async () => {
    const mods: ModuleSwitches = { ...ALL_ON };
    const h = harness({ docs: CASE, modules: mods });
    const p = await proposeRouteChange(h.deps, { method: "PATCH", path: "/api/assr/42", body: { priority: "high" }, company: null, beforePath: null, title: null });
    mods["service-cases"] = { on: false, high: false };
    const c = await confirmRouteAction(h.deps, h.rows.get(idOf(p.text)) as PendingAction, "client-1", false);
    expect(c.isError).toBe(true);
    expect(h.writes).toHaveLength(0);
    expect(h.audits[0].action).toBe("ai_connector.write_refused");
  });

  it("another company's record is refused: the before-read as the person must succeed", async () => {
    const h = harness({ docs: {} });
    const p = await proposeRouteChange(h.deps, { method: "PATCH", path: "/api/assr/42", body: { priority: "high" }, company: "2990", beforePath: null, title: null });
    expect(p.isError).toBe(true);
    expect(p.text).toMatch(/does not exist in this company/);
    expect(h.rows.size).toBe(0);
  });

  it("an unknown route is refused", async () => {
    const h = harness({});
    const p = await proposeRouteChange(h.deps, { method: "PATCH", path: "/api/nothing/here", body: {}, company: null, beforePath: null, title: null });
    expect(p.isError).toBe(true);
    expect(p.status).toBe(404);
  });
});

describe("named wrappers", () => {
  it("propose_po_supplier_date fills the next empty Supplier Date slot with the editor's version token", async () => {
    const h = harness({
      user: user(["*"]),
      docs: {
        "/api/search?q=HC-PO-1": { hits: [{ type: "purchase_order", id: "po-uuid", title: "HC-PO-1" }] },
        "/api/scm/mfg-purchase-orders/po-uuid": { purchaseOrder: { id: "po-uuid", supplier_delivery_date_2: "2026-12-01", supplier_delivery_date_3: null, updated_at: "2026-12-10T01:00:00Z" } },
      },
    });
    const p = await runRouteTool(h.deps, "propose_po_supplier_date", { number: "HC-PO-1", date: "2026-12-20" }, null);
    expect(p.isError).toBe(false);
    const row = h.rows.get(idOf(p.text));
    expect(row?.payload.body).toEqual({ supplierDeliveryDate3: "2026-12-20", expectedUpdatedAt: "2026-12-10T01:00:00Z" });
  });

  it("are listed only while their module is on", () => {
    const off: ModuleSwitches = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: false, high: false }]));
    expect(routeToolVisible("propose_change", true, off)).toBe(false);
    expect(routeToolVisible("propose_so_update", true, { ...off, "sales-orders": { on: true, high: false } })).toBe(true);
    expect(routeToolVisible("propose_so_update", false, ALL_ON)).toBe(false);
    expect(routeToolVisible("whoami", false, off)).toBe(true);
  });
});

describe("tool annotations", () => {
  it("every tool says whether it reads or writes; propose tools are not destructive, confirm_action is", () => {
    for (const t of MCP_TOOLS as readonly { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }[]) {
      expect(typeof t.annotations?.readOnlyHint, t.name).toBe("boolean");
      if (t.name.startsWith("propose_")) expect(t.annotations?.destructiveHint, t.name).toBe(false);
    }
    const confirm = (MCP_TOOLS as readonly { name: string; annotations?: { destructiveHint?: boolean } }[]).find((t) => t.name === "confirm_action");
    expect(confirm?.annotations?.destructiveHint).toBe(true);
    for (const t of [...ROUTE_TOOLS, ...READ_EXTRA_TOOLS]) expect(MCP_TOOLS.map((x) => x.name)).toContain(t.name);
  });
});

describe("a removal only where the owner opened it, and only after the row is shown (owner 2026-12-15, narrowed 2026-12-22)", () => {
  const saysDeleteIndependentOfIsDeleteAction = (r: { method: string; path: string }): boolean => r.method === "DELETE" || /delete|remove/i.test(r.path.replace(/:[A-Za-z_][A-Za-z0-9_]*/g, ""));
  const concrete = (path: string): string => path.replace(/:[A-Za-z_][A-Za-z0-9_]*(\{[^}]*\})?/g, "1");

  it("every removal is either shut with the removal reason, or opened by name at high with a row the AI can read first", () => {
    const deletes = WRITE_CATALOG.filter(saysDeleteIndependentOfIsDeleteAction);
    expect(deletes.length).toBeGreaterThan(150);
    const shut = deletes.filter((r) => !r.opened);
    expect(shut.length).toBeGreaterThan(30);
    const leaking = shut.filter((r) => r.tier !== "never" || r.reason !== DELETE_REASON || !routeClosed(r) || routeWritable(r.method, concrete(r.path)));
    expect(leaking.map((r) => `${r.method} ${r.path} (${r.tier}: ${r.reason})`)).toEqual([]);
    const opened = deletes.filter((r) => r.opened);
    expect(opened.length).toBeGreaterThan(100);
    const badly = opened.filter((r) => r.tier !== "high" || !(r.removes || r.before));
    expect(badly.map((r) => `${r.method} ${r.path} (${r.tier})`), "an opened removal is high and has a page that shows the row").toEqual([]);
    expect(WRITE_CATALOG.filter((r) => r.method === "DELETE" && r.tier !== "never" && !r.opened)).toEqual([]);
  });

  it("no tier, override or switch turns an unopened removal on", () => {
    const forged: CatalogRoute = { ...(WRITE_CATALOG.find((r) => r.method === "DELETE" && !r.opened) as CatalogRoute), tier: "normal", reason: "" };
    expect(routeClosed(forged)).toBe(true);
    expect(routeClosed({ ...forged, method: "POST", path: "/api/scm/credit-notes/:id/allocations/:allocationId/remove" })).toBe(true);
    expect(isDeleteAction("delete", "/api/x/1")).toBe(true);
    expect(isDeleteAction("POST", "/api/scm/scan-gr/jobs/clear-failed")).toBe(true);
    expect(isDeleteAction("POST", "/api/x/:id/:act{cancel|delete}")).toBe(true);
    expect(isDeleteAction("PATCH", "/api/scm/mfg-sales-orders/:deletedId")).toBe(false);
    expect(isDeleteAction("PATCH", "/api/scm/quotes/:id/cancel")).toBe(false);
    expect(DELETE_WORDS).toEqual(expect.arrayContaining(["delete", "remove"]));
  });

  it("propose_change refuses an unopened removal with every switch on and every permission, and stores nothing", async () => {
    for (const [method, path] of [["DELETE", "/api/scm/mrp-supplier-picks/5"], ["POST", "/api/scm/scan-gr/jobs/clear-failed"]] as const) {
      const h = harness({ user: user(["*"]), docs: CASE });
      const p = await proposeRouteChange(h.deps, { method, path, body: {}, company: null, beforePath: null, title: null });
      expect(p.isError).toBe(true);
      expect(p.status).toBe(403);
      expect(p.text).toContain(DELETE_REASON);
      expect(h.rows.size).toBe(0);
    }
    const unknown = harness({ user: user(["*"]), docs: CASE });
    const u = await proposeRouteChange(unknown.deps, { method: "DELETE", path: "/api/not/a/route", body: {}, company: null, beforePath: null, title: null });
    expect([u.isError, u.status]).toEqual([true, 404]);
    expect(unknown.rows.size).toBe(0);
  });

  it("confirm, the ERP Approve click and the door all refuse an unopened removal row that somehow exists", async () => {
    const h = harness({ user: user(["*"]), docs: CASE });
    const row: PendingAction = { id: "mcpx_d", kind: "route", payload: { method: "DELETE", path: "/api/scm/mrp-supplier-picks/5", body: {}, company: null, before: null, fingerprint: null }, summary: "DELETE /api/scm/mrp-supplier-picks/5" } as unknown as PendingAction;
    for (const approved of [false, true]) {
      const c = await confirmRouteAction(h.deps, row, approved ? "erp-approval" : "client-1", approved);
      expect(c.isError).toBe(true);
    }
    expect(h.writes).toHaveLength(0);
    armAction("mcpx_del", ROUTE_KIND, "tok", "DELETE", "/api/scm/mrp-supplier-picks/5", 0);
    expect(admitMcpWrite({ method: "DELETE", path: "/api/scm/mrp-supplier-picks/5", actionId: "mcpx_del", tokenId: "tok", now: 1 })).toBe(false);
    armAction("mcpx_rm", "note", "tok", "POST", "/api/scm/credit-notes/1/allocations/2/remove", 0);
    expect(admitMcpWrite({ method: "POST", path: "/api/scm/credit-notes/1/allocations/2/remove", actionId: "mcpx_rm", tokenId: "tok", now: 1 })).toBe(false);
  });

  it("an opened removal is refused until the row is found, and the card says what goes (owner 2026-12-22)", async () => {
    const missing = harness({ user: user(["*"]), docs: { "/api/assr/42": { items: [{ id: 9, description: "A sofa leg" }] } } });
    const gone = await proposeRouteChange(missing.deps, { method: "DELETE", path: "/api/assr/42/items/5", body: {}, company: null, beforePath: null, title: null });
    expect(gone.isError, "row 5 is not on the case").toBe(true);
    expect(gone.text).toMatch(/Do it in the ERP/);
    expect(missing.rows.size).toBe(0);

    const h = harness({ user: user(["*"]), docs: { "/api/assr/42": { items: [{ id: 5, description: "A sofa leg", qty: 2 }] } } });
    const p = await proposeRouteChange(h.deps, { method: "DELETE", path: "/api/assr/42/items/5", body: {}, company: null, beforePath: null, title: null });
    expect(p.isError, p.text).toBe(false);
    expect(p.text).toMatch(/This takes away/);
    expect(p.text).toContain("A sofa leg");
    expect(p.text).toMatch(/cannot bring it back/);
    const stored = [...h.rows.values()][0] as unknown as { payload: { removalPin?: string } };
    expect(typeof stored.payload.removalPin, "the row it showed is pinned and re-checked at Approve").toBe("string");
    expect(matchRoute("DELETE", "/api/assr/42/items/5")?.route.tier, "a removal always waits for the person's own Approve").toBe("high");
  });
});

describe("a password or PIN is typed by the person, never sent by the AI (owner 2026-12-22)", () => {
  const PIN_ROUTE = { method: "POST", path: "/api/pos-admin/cashiers" } as const;
  const CASHIER = { code: "ZZ1", name: "ZZTEST cashier" };
  const row = (): PendingAction =>
    ({ id: "mcpx_pin", kind: "route", payload: { method: PIN_ROUTE.method, path: PIN_ROUTE.path, body: CASHIER, company: null, before: null, fingerprint: null, typed: { key: "pin", label: "The PIN", rule: "^[0-9]{4,6}$" } }, summary: "Set the PIN" }) as unknown as PendingAction;

  it("the AI cannot put it in the body at all", async () => {
    const h = harness({ user: user(["*"]) });
    const p = await proposeRouteChange(h.deps, { method: PIN_ROUTE.method, path: PIN_ROUTE.path, body: { ...CASHIER, pin: "1234" }, company: null, beforePath: null, title: null });
    expect(p.isError).toBe(true);
    expect(p.text).toMatch(/passwords, PINs, tokens and keys/);
    expect(h.rows.size).toBe(0);
  });

  it("confirm from the chat is refused, and the ERP Approve click needs the typed value to fit", async () => {
    const chat = harness({ user: user(["*"]) });
    const fromChat = await confirmRouteAction(chat.deps, row(), "client-1", false);
    expect(fromChat.isError).toBe(true);
    expect(chat.writes).toHaveLength(0);

    const blank = harness({ user: user(["*"]) });
    const noPin = await confirmRouteAction(blank.deps, row(), "erp-approval", true);
    expect(noPin.isError, "approved in the ERP but the box was left empty").toBe(true);
    expect(blank.writes).toHaveLength(0);

    const wrong = harness({ user: user(["*"]) });
    const badPin = await confirmRouteAction(wrong.deps, row(), "erp-approval", true, undefined, undefined, "12");
    expect(badPin.isError).toBe(true);
    expect(badPin.text).toMatch(/does not fit what the ERP accepts/);
    expect(wrong.writes).toHaveLength(0);
  });

  it("the typed value reaches the ERP once and is written nowhere else", async () => {
    const h = harness({ user: user(["*"]) });
    const out = await confirmRouteAction(h.deps, row(), "erp-approval", true, undefined, undefined, "4321");
    expect(out.isError, out.text).toBe(false);
    expect(h.writes).toHaveLength(1);
    expect((h.writes[0].body as { pin?: string }).pin).toBe("4321");
    expect(JSON.stringify(h.audits), "the audit trail never carries the PIN").not.toContain("4321");
    expect(JSON.stringify([...h.rows.values()])).not.toContain("4321");
    expect(out.text).not.toContain("4321");
  });

  it("a removal is never proposed in a batch", async () => {
    const h = harness({ user: user(["*"]), docs: CASE });
    const notReached: ProposeOne = async () => ({ isError: true, status: 400, text: "not reached", note: "not reached", target: "" });
    const { rows, refused } = await prepareRows(h.deps, [{ method: "DELETE", path: "/api/assr/42/items/5", body: {} }], null, notReached, false);
    expect(rows).toHaveLength(0);
    expect(refused.map((r) => r.out.text).join(" ")).toMatch(/one at a time, not in a batch/);
  });

  it("at Approve the row is read again: if it changed or is gone, nothing runs (owner 2026-12-22)", async () => {
    const docs = { "/api/assr/42": { items: [{ id: 5, description: "A sofa leg", qty: 2 }] } };
    const h = harness({ user: user(["*"]), docs });
    const p = await proposeRouteChange(h.deps, { method: "DELETE", path: "/api/assr/42/items/5", body: {}, company: null, beforePath: null, title: null });
    expect(p.isError, p.text).toBe(false);
    const [id, stored] = [...h.rows.entries()][0];
    const row = { id, kind: "route", payload: stored.payload, summary: stored.summary } as unknown as PendingAction;

    const moved = harness({ user: user(["*"]), docs: { "/api/assr/42": { items: [{ id: 5, description: "A sofa leg", qty: 7 }] } } });
    const c1 = await confirmRouteAction(moved.deps, row, "erp-approval", true);
    expect(c1.isError, "the row is not the one the card showed").toBe(true);
    expect(moved.writes).toHaveLength(0);

    const gone = harness({ user: user(["*"]), docs: { "/api/assr/42": { items: [] } } });
    const c2 = await confirmRouteAction(gone.deps, row, "erp-approval", true);
    expect(c2.isError, "somebody else took it away first").toBe(true);
    expect(gone.writes).toHaveLength(0);

    const same = harness({ user: user(["*"]), docs });
    const c3 = await confirmRouteAction(same.deps, row, "erp-approval", true);
    expect(c3.isError, c3.text).toBe(false);
    expect(same.writes.map((w) => `${w.method} ${w.path}`)).toEqual(["DELETE /api/assr/42/items/5"]);
  });

  it("a row with a typed box is never approved in a batch and never handed to a stand-in", () => {
    expect(notDelegableReason({ method: PIN_ROUTE.method, path: PIN_ROUTE.path, typed: { key: "pin" } })).toMatch(/typed by the person themselves/);
    expect(notDelegableReason({ method: "DELETE", path: "/api/assr/42/items/5", removalPin: "x" })).toMatch(/approved by the person themselves/);
    expect(notDelegableReason({ method: "POST", path: "/api/pos-admin/items/keep-categories", removesRows: true })).toMatch(/approved by the person themselves/);
  });
});

describe("the five holes the pre-merge review of #6778 found", () => {
  it("an opened removal whose row is read from a list page reaches its card instead of 'no page the AI can read first'", async () => {
    const h = harness({
      user: user(["*"]),
      docs: { "/api/hr/employees": { employees: [{ id: 7, name: "Ahmad", employee_no: "E0231", department: "Workshop" }] } },
    });
    const out = await proposeRouteChange(h.deps, { method: "DELETE", path: "/api/hr/employees/7", body: {}, company: "HOUZS", beforePath: null, title: null });
    expect(out.isError).toBe(false);
    const row = [...h.rows.values()][0];
    expect(String(row.payload.summary)).toContain("- name: Ahmad");
    expect(row.payload.removalPin).toBeTruthy();
  });

  it("the approval card keeps the lines that say WHAT is taken away", () => {
    const summary = ["Take an employee record away", "This takes away an employee record:", "- name: Ahmad", "- employee_no: E0231", "It is deleted, and the AI cannot bring it back."].join("\n");
    const view = approvalView(
      { id: "1", kind: "route", outcome: "awaiting_approval", used_at: null, created_at: "2026-12-23T00:00:00Z", expires_at: "2099-01-01T00:00:00Z", payload_json: JSON.stringify({ tier: "high", method: "DELETE", path: "/api/hr/employees/7", body: {}, removalPin: "x", summary }) },
      Date.parse("2026-12-23T01:00:00Z"),
    );
    expect(view?.lines).toContain('Name: "Ahmad"');
    expect(view?.lines).toContain("Employee number: E0231");
  });

  it("a batch refuses a removal that is not spelled DELETE", async () => {
    const h = harness({ user: user(["*"]) });
    const notReached: ProposeOne = async () => ({ isError: true, status: 400, text: "not reached", note: "not reached", target: "" });
    const { refused } = await prepareRows(h.deps, [{ method: "POST", path: "/api/projects/5/archive", body: {} }], null, notReached, false);
    expect(refused.map((r) => r.out.text).join(" ")).toMatch(/one at a time, not in a batch/);
  });

  it("removes_rows waives the row checks only where the route really replaces a list", () => {
    const route = WRITE_CATALOG.find((r) => r.method === "POST" && r.path.endsWith("/amendments")) as CatalogRoute;
    expect(route.replacesRows).toBe(true);
    expect(waivesRowChecks(route, true)).toBe(true);
    const plain: CatalogRoute = { ...route, replacesRows: undefined, listKeys: undefined, keepMapKeys: undefined };
    expect(waivesRowChecks(plain, true)).toBe(false);
    expect(bodyRefusal(plain, { changeType: "REMOVE" }, waivesRowChecks(plain, true))).toContain("removes_rows");
  });

  it("a removes.page route with no row id in its path will not guess a row", async () => {
    const route = WRITE_CATALOG.find((r) => r.removes?.page !== undefined && !r.path.includes(":"));
    if (!route) return;
    const card = await removalCard(async () => ({ ok: true, status: 200, value: { accounts: [{ code: "", name: "Blank" }] } }), route, {}, "HOUZS", "", "");
    expect(card.ok).toBe(false);
  });
});

describe("a card that could only fail, or left something out (drill 2026-12-25)", () => {
  const propose = (path: string, body: Record<string, unknown>, docs: Record<string, unknown> = {}) => {
    const h = harness({ user: user(["*"]), docs });
    return proposeRouteChange(h.deps, { method: "POST", path, body, company: "HOUZS", beforePath: null, title: null });
  };
  const SO = { "/api/scm/mfg-sales-orders/ZZ-SO-1": { salesOrder: { doc_no: "ZZ-SO-1", version: 1 } } };

  it("a customer payment without its slip is refused before anyone approves it; money moved from a cancelled order still goes", async () => {
    const pay = { method: "cash", amountSen: 50000, paidAt: "2026-12-25" };
    for (const [path, body] of [["/payments", pay], ["/payments", { ...pay, uploadSessionId: "11111111-1111-4111-8111-111111111111" }], ["/payment-backdate-requests", { ...pay, reason: "late" }], ["/payments/9/slip", { uploadSessionId: "x", reason: "y" }]] as const) {
      const out = await propose(`/api/scm/mfg-sales-orders/ZZ-SO-1${path}`, body, SO);
      expect(out.isError, path).toBe(true);
      expect(out.text, path).toMatch(/only with its payment slip.*Payments card/);
    }
    expect((await propose("/api/scm/mfg-sales-orders/ZZ-SO-1/payments", { ...pay, method: "converted", convertedFromDocNo: "ZZ-SO-0" }, SO)).isError).toBe(false);
  });

  it("the service case card says the customer is not messaged", async () => {
    const out = await propose("/api/assr", { doc_no: "ZZ-SO-1", complaint_issue: "ZZTEST", issue_category: "Handling" });
    expect(JSON.parse(out.text).summary).toMatch(/The customer is NOT sent the usual .*WhatsApp for a case opened through the AI/);
  });

  it("receiving part of a PO and billing part of a receipt take the fields the ERP reads", async () => {
    const grn = await propose("/api/scm/grns/from-po-items", { picks: [{ poItemId: "11111111-1111-4111-8111-111111111111", qty: 2 }], receivedDate: "2026-12-25", deliveryNoteRef: "ZZ-DN" });
    expect(grn.isError, grn.text).toBe(false);
    expect(JSON.parse(grn.text).summary).toContain("ZZ-DN");
    const pi = await propose("/api/scm/purchase-invoices/from-grn-items", { picks: [{ grnItemId: "11111111-1111-4111-8111-111111111111", qty: 1 }], supplierInvoiceNumber: "ZZ-INV" });
    expect(pi.isError, pi.text).toBe(false);
  });

  it("no action lists the ERP's reply as the fields to send", () => {
    const reply = WRITE_CATALOG.filter((r) => r.tier !== "never" && (r.body ?? []).some((k) => ["ok", "created", "response"].includes(k)));
    expect(reply.map((r) => `${r.method} ${r.path}`)).toEqual([]);
  });
});

describe("the same new record twice", () => {
  const ask = (twin: RouteWriteDeps["twin"], method = "POST") => {
    const h = harness({ user: user(["*"]), docs: { "/api/assr/42": { case: { id: 42, status: "closed", priority: "low" } } } });
    return proposeRouteChange({ ...h.deps, twin }, { method, path: method === "POST" ? "/api/assr/42/reopen" : "/api/assr/42", body: method === "POST" ? {} : { priority: "high" }, company: "HOUZS", beforePath: null, title: null });
  };
  it("warns on the card and still lets the person confirm: two identical records can be genuine", async () => {
    const asked: unknown[] = [];
    const out = await ask(async (p) => { asked.push(p); return { state: "sent", at: "2026-12-25T02:00:00Z" }; });
    expect(out.isError).toBe(false);
    expect(JSON.parse(out.text).summary).toMatch(/Warning: you already sent exactly this through the AI at .* Check the ERP first/);
    expect(asked).toEqual([{ method: "POST", path: "/api/assr/42/reopen", company: "HOUZS", body: {} }]);
  });
  it("says nothing when there is none or for an edit of an existing record, and says so when it could not be checked", async () => {
    for (const out of [await ask(async () => ({ state: "none" })), await ask(async () => ({ state: "sent", at: "2026-12-25T02:00:00Z" }), "PATCH")]) {
      expect(out.isError).toBe(false);
      expect(out.text).not.toContain("Warning: you already sent");
    }
    expect((await ask(async () => ({ state: "unread" }))).text).toContain("could not be checked whether you already sent exactly this");
  });
});

describe("an ordinary change whose answer never came back", () => {
  it("is not known, not a thrown error and not refused", async () => {
    const h = harness({ user: user(["service_cases.write"]), docs: { "/api/assr/42": { case: { id: 42, priority: "low" } } } });
    const p = await proposeRouteChange(h.deps, { method: "PATCH", path: "/api/assr/42", body: { priority: "high" }, company: "HOUZS", beforePath: null, title: null });
    const row = h.rows.get((JSON.parse(p.text) as { confirmationId: string }).confirmationId) as PendingAction;
    const out = await confirmRouteAction({ ...h.deps, write: async () => { throw new Error("network"); } }, row, "zz", false);
    expect(out).toMatchObject({ isError: true });
    expect(out.text).toMatch(/^It is not known whether this was saved/);
  });
});
