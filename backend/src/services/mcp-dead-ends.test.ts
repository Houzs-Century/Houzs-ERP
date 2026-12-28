import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import { classifyPath } from "./mcp-access";
import DEAD from "./mcp-dead-ends.json";
import { isDeleteAction, matchRoute, WRITE_CATALOG, type CatalogRoute } from "./mcp-route-catalog";
import { removalPath } from "./mcp-route-removal";
import { bodyRefusal, proposeRouteChange, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";

const dead = DEAD.routes as Record<string, string>;
const keyOf = (r: CatalogRoute): string => `${r.method} ${r.path}`;
const open = WRITE_CATALOG.filter((r) => r.tier !== "never");
const sample = (type: string | undefined): unknown => ({ array: [], object: {}, boolean: true, integer: 1, number: 1 })[(type ?? "string").split("|")[0]] ?? "x1";
const params = (path: string): Record<string, string> => Object.fromEntries([...path.matchAll(/:([A-Za-z_]\w*)/g)].map((m) => [m[1], "1"]));

const propose = async (method: string, path: string, body: Record<string, unknown>, value: unknown = { id: 1 }) => {
  const read: string[] = [];
  const perms = ["*"];
  const deps: RouteWriteDeps = {
    user: { id: 9, email: "staff@houzs.test", name: "Staff", status: "active", permissions: perms, permissions_set: new Set(perms), page_access: {}, scm_l2_configured: false } as unknown as AuthUser,
    read: async (p) => {
      read.push(p);
      const ok = classifyPath(p.split("?")[0]);
      return ok.ok ? { ok: true, status: 200, value, note: "", target: p } : { ok: false, status: 403, message: "blocked", note: "", target: p };
    },
    switches: async () => ({ master: true, modules: Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }])) }),
    twin: async () => ({ state: "none" }),
    createPending: async () => "mcpx_1",
    finish: async () => undefined,
    write: async () => ({ status: 500, body: null }),
    audit: async () => undefined,
    now: () => 1_000_000,
    approvalsUrl: () => "https://erp.example.com/ai-connector",
  };
  return { out: await proposeRouteChange(deps, { method, path, body, company: "HOUZS", beforePath: null, title: null }), read };
};

describe("an opened action is one a proposal can get through, or it is a listed dead end", () => {
  it("every field the ERP requires is one the AI may send", () => {
    const stuck = open.filter((r) => (r.requireKeys ?? []).some((k) => bodyRefusal({ ...r, requireKeys: undefined, requireAll: undefined, requireBody: undefined }, { [k]: sample(r.types?.[k]) }, true) !== null)).map(keyOf);
    expect(stuck.filter((k) => !dead[k])).toEqual([]);
    expect(stuck).toContain("PATCH /api/hr/employees/:id");
  });

  it("every removal has a page the AI may read, with every id filled in", () => {
    const stuck = open.filter((r) => isDeleteAction(r.method, r.path)).filter((r) => {
      const at = removalPath(r, params(r.path), "1", "");
      return !at.ok || /[{}]/.test(at.path) || !classifyPath(at.path.split("?")[0]).ok || (r.removes?.page !== undefined && !r.path.includes(":"));
    }).map(keyOf);
    expect(stuck.filter((k) => !dead[k])).toEqual([]);
    expect(stuck).toContain("DELETE /api/mail-center/labels/:id");
  });

  it("every dead end is still open in the catalogue, is really refused, and says why", async () => {
    for (const [k, why] of Object.entries(dead)) {
      const [method, path] = k.split(" ");
      const r = open.find((x) => keyOf(x) === k);
      expect(r, k).toBeDefined();
      expect(why.length, k).toBeGreaterThan(40);
      const body = Object.fromEntries((r?.body ?? []).map((f) => [f, sample(r?.types?.[f])]));
      expect((await propose(method, path.replace(/:\w+/g, "1"), body)).out.isError, k).toBe(true);
    }
  });

  it("the ones staff use get through: pulling a month's trips, typing the forecast, renaming and recomposing sofas", async () => {
    for (const [method, path, body] of [
      ["POST", "/api/hr/trip-pay/pull", { month: "2026-12" }],
      ["PUT", "/api/scm/accounting/forecast/performance", { month: "2026-12", line: "a:900-0000", cells: { HQ: { amtSen: 198000 } } }],
      ["POST", "/api/scm/maintenance-config/sofa-compartments/rename", { from: "1A(LFH)", to: "1A(LHF)", apply: true }],
      ["POST", "/api/scm/sofa-combos/recompose", { baseModel: "ZZTEST", from: ["1A"], to: ["2A"] }],
    ] as const) {
      const { out } = await propose(method, path, body);
      expect(out.isError, `${path}: ${out.text}`).toBe(false);
    }
    expect((await propose("POST", "/api/scm/maintenance-config/sofa-compartments/rename", { from: "1A", to: "zz@example.com", apply: true })).out.isError).toBe(true);
    expect((await propose("POST", "/api/hr/trip-pay/pull", {})).out.isError).toBe(true);
  });

  it("an id written with a pattern in the route is filled in before the row is read", async () => {
    const { out, read } = await propose("DELETE", "/api/assr/1/access/7", {}, { id: 1, access: [{ user_id: 7, name: "ZZTEST Helper" }] });
    expect(matchRoute("DELETE", "/api/assr/1/access/7")).not.toBeNull();
    expect(out.isError, out.text).toBe(false);
    expect(read).toContain("/api/assr/1");
  });
});
