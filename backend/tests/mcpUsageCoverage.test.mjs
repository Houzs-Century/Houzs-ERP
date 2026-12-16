import { expect, test } from "vitest";
import { coverage, HARD_PATH, HARD_RULE, hardRule, matchRoutes, print, usageRows, verbOf } from "../scripts/mcp-usage-coverage.mjs";

const ROUTES = [
  { method: "POST", path: "/api/scm/mfg-sales-orders", module: "sales-orders", tier: "high", reason: "" },
  { method: "PATCH", path: "/api/scm/mfg-sales-orders/:id", module: "sales-orders", tier: "normal", reason: "" },
  { method: "DELETE", path: "/api/scm/mfg-sales-orders/:id", module: "sales-orders", tier: "never", reason: "delete is never offered through the AI connector" },
  { method: "POST", path: "/api/scm/autocount-outbox/push", module: "accounting", tier: "never", reason: "a manual push or sync to another system" },
  { method: "POST", path: "/api/auth/login", module: "admin", tier: "never", reason: "sign-in, sign-out and passwords" },
];

test("reads a change-log summary, a by-module summary and raw audit rows", () => {
  expect(usageRows({ data: { byResourceAction: [{ resource: "sales-orders", action: "created", n: "7" }] } })).toEqual([{ resource: "sales-orders", action: "create", n: 7 }]);
  expect(usageRows({ byModule: [{ module: "accounting", actions: { push: 3 } }] })).toEqual([{ resource: "accounting", action: "push", n: 3 }]);
  expect(usageRows('{"data":[{"action":"so.update","entity_type":"sales-orders"},{"action":"auth.login"}]}')).toEqual([
    { resource: "sales-orders", action: "update", n: 1 },
    { resource: "auth", action: "login", n: 1 },
  ]);
  expect(() => usageRows({ nothing: 1 })).toThrow(/not a usage summary/);
  expect(verbOf("settings.branding.updated")).toBe("update");
});

test("matches a module x action to its catalog routes by module or path", () => {
  expect(matchRoutes("sales-orders", "create", ROUTES).map((r) => r.method)).toEqual(["POST"]);
  expect(matchRoutes("sales-orders", "update", ROUTES).map((r) => r.method)).toEqual(["PATCH"]);
  expect(matchRoutes("accounting", "push", ROUTES).map((r) => r.path)).toEqual(["/api/scm/autocount-outbox/push"]);
  expect(matchRoutes("warehouse", "create", ROUTES)).toEqual([]);
});

test("sorts usage into AI can do it / candidates to open / no route; a hard rule is never a candidate", () => {
  const rows = [
    { resource: "sales-orders", action: "create", n: 40 },
    { resource: "sales-orders", action: "delete", n: 30 },
    { resource: "accounting", action: "push", n: 12 },
    { resource: "auth", action: "login", n: 90 },
    { resource: "warehouse", action: "create", n: 3 },
    { resource: "sales-orders", action: "update", n: 2 },
  ];
  const r = coverage(rows, { min: 5, routes: ROUTES });
  expect(r.aiCan).toEqual([{ module: "sales-orders", action: "create", changes: 40, tier: "high", route: "POST /api/scm/mfg-sales-orders" }]);
  expect(r.openUp.map((e) => `${e.module} ${e.action}`)).toEqual(["accounting push"]);
  expect(r.noRoute.map((e) => `${e.module} ${e.action}`)).toEqual(["warehouse create"]);
  expect(HARD_RULE.test("delete is never offered through the AI connector")).toBe(true);
  expect(HARD_RULE.test("a manual push or sync to another system")).toBe(false);
  const text = print(r);
  expect(text).toContain("1. Used often (5+ changes) and the AI can do it: 1");
  expect(text).not.toMatch(/ZZTEST|@|RM \d/);
});

test("runs against the real catalog", () => {
  const r = coverage([{ resource: "sales-orders", action: "create", n: 10 }]);
  expect(r.aiCan.length + r.openUp.length + r.noRoute.length).toBeGreaterThan(0);
});

test("a hard rule is told by method and path first, then by the reason", () => {
  const r = (method, path, reason = "a manual push or sync to another system") => ({ method, path, reason, tier: "never" });
  expect(hardRule(r("DELETE", "/api/scm/notes/:id"))).toBe(true);
  for (const p of ["/api/auth/login", "/api/users/:id/password", "/api/branding", "/api/scm/suppliers/:id/bank", "/api/scm/do/:id/send-to-customer", "/api/mcp-admin/switches", "/api/meetings/:id/share-link", "/api/scm/files/upload"]) expect(hardRule(r("POST", p)), p).toBe(true);
  expect(hardRule(r("POST", "/api/scm/autocount-outbox/push"))).toBe(false);
  for (const reason of ["the supplier's bank account", "sends a message or document outside the company", "sends email: only propose_email"]) expect(HARD_RULE.test(reason), reason).toBe(true);
  expect(HARD_PATH.test("/api/scm/mfg-sales-orders/:id")).toBe(false);
  expect(hardRule({ method: "POST", path: "/api/meetings/meetings/:id/:act{cancel|start|end}", reason: "notifies outside guests by email (review 2026-12-15)" })).toBe(true);
  expect(hardRule({ method: "PUT", path: "/api/pos-admin/events/:projectId", reason: "POS event setup: replaces the event's cashiers, items and prices (review 2026-12-15)" })).toBe(true);
  const rows = [{ resource: "suppliers", action: "update", n: 20 }];
  const routes = [{ method: "PATCH", path: "/api/scm/suppliers/:id/bank", module: "suppliers", tier: "never", reason: "reworded: a supplier field" }];
  expect(coverage(rows, { min: 5, routes }).openUp).toEqual([]);
});

test("on the real catalog, the meeting cancel / start / end and the POS event setup are never candidates", () => {
  const r = coverage([{ resource: "meetings", action: "cancel", n: 50 }, { resource: "meetings", action: "start", n: 50 }, { resource: "pos-admin", action: "update", n: 50 }], { min: 5 });
  const open = r.openUp.flatMap((e) => e.routes).join("\n");
  expect(open).not.toContain("/api/meetings/meetings/:id/:act");
  expect(open).not.toContain("PUT /api/pos-admin/events/:projectId");
});
