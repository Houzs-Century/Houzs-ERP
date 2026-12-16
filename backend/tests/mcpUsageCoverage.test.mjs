import { expect, test } from "vitest";
import { coverage, HARD_RULE, matchRoutes, print, usageRows, verbOf } from "../scripts/mcp-usage-coverage.mjs";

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
