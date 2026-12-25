import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import mcpAdminRoutes from "../routes/mcpAdmin";
import { applySwitchList, catalogModules, currentPreset, planModules, presetSwitches, readPlan, validateSwitchList } from "./mcp-switch-plan";
import { ACTION_SWITCH_KEYS, ACTIONS_KEY, moduleSwitchKey } from "./mcp-store";
import { matchRoute } from "./mcp-route-catalog";
import { proposeRouteChange, switchTierOf } from "./mcp-route-writes";
import { routeWritable } from "./mcp-route-catalog";
import type { Env } from "../types";
import type { AuthUser } from "./auth";

type Stmt = { sql: string; args: unknown[] };

function settingsDb(initial: Record<string, string> = {}) {
  const kv = new Map<string, string>(Object.entries(initial));
  const audits: unknown[][] = [];
  let batches = 0;
  const exec = (st: Stmt) => {
    if (st.sql.startsWith("INSERT INTO app_settings")) kv.set(String(st.args[0]), String(st.args[1]));
    else if (st.sql.startsWith("INSERT INTO audit_events")) audits.push(st.args);
  };
  const statement = (sql: string) => {
    const st: Stmt & { bind(...a: unknown[]): typeof st; run(): Promise<{ success: true }>; first(): Promise<null>; all(): Promise<{ results: Record<string, unknown>[] }> } = {
      sql: sql.replace(/\s+/g, " ").trim(),
      args: [],
      bind(...a: unknown[]) {
        st.args = a;
        return st;
      },
      async run() {
        exec(st);
        return { success: true };
      },
      async first() {
        return null;
      },
      async all() {
        if (st.sql.startsWith("SELECT key, value FROM app_settings")) return { results: st.args.filter((k) => kv.has(String(k))).map((k) => ({ key: k, value: kv.get(String(k)) })) };
        return { results: [] };
      },
    };
    return st;
  };
  const db = {
    prepare: statement,
    async batch(list: Stmt[]) {
      batches += 1;
      for (const st of list) exec(st);
      return [];
    },
  };
  return { db: db as unknown as Env["DB"], kv, audits, batches: () => batches };
}

const admin = { id: 1, name: "ZZTEST Super Admin", email: "zztest-admin@houzs.test", status: "active", permissions: ["*"], permissions_set: new Set(["*"]) };
const connectorAdmin = { id: 2, name: "ZZTEST AI Admin", email: "zztest-ai-admin@houzs.test", status: "active", permissions: ["ai_connector.manage"], permissions_set: new Set(["ai_connector.manage"]) };
const staff = { id: 9, name: "ZZTEST Staff", email: "zztest@houzs.test", status: "active", permissions: [], permissions_set: new Set<string>() };

function appAs(user: Record<string, unknown>, db: Env["DB"], sessionOrigin?: string) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    (c as unknown as { set(k: string, v: unknown): void }).set("user", user);
    (c as unknown as { set(k: string, v: unknown): void }).set("sessionOrigin", sessionOrigin);
    await next();
  });
  app.route("/", mcpAdminRoutes);
  return (method: string, path: string, body?: unknown) =>
    app.request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) }, { DB: db });
}

describe("AI permissions: one list of switches (switch plan)", () => {
  it("lists every catalog module with changes plus the named-action rows; accounting has only high-risk changes but the line-account suggestion", () => {
    const mods = catalogModules();
    expect(mods.length).toBeGreaterThan(5);
    expect(mods.every((m) => m.normal + m.high > 0)).toBe(true);
    const acc = mods.find((m) => m.module === "accounting");
    expect(acc?.normal, "only the line-account suggestion, which writes nothing (audit 2026-12-17)").toBe(1);
    expect(acc?.high).toBeGreaterThan(0);
    expect(planModules().map((m) => m.module)).toEqual(expect.arrayContaining(["@mail-reply", "@notes"]));
  });

  it("presets: read = all off, everyday = all normal, full = high where a row has high-risk changes", () => {
    expect(presetSwitches("read").every((s) => !s.normal && !s.high)).toBe(true);
    expect(presetSwitches("everyday").every((s) => s.normal && !s.high)).toBe(true);
    const full = presetSwitches("full");
    expect(full.find((s) => s.module === "accounting")).toEqual({ module: "accounting", normal: true, high: true });
    expect(full.find((s) => s.module === "@notes")).toEqual({ module: "@notes", normal: true, high: false });
    expect(currentPreset([{ hasHigh: true, level: "off" }])).toBe("read");
    expect(currentPreset([{ hasHigh: true, level: "high" }, { hasHigh: false, level: "normal" }])).toBe("full");
    expect(currentPreset([{ hasHigh: true, level: "normal" }, { hasHigh: false, level: "off" }])).toBe("custom");
  });

  it("refuses unknown rows, duplicates, non-booleans and High on a row without high-risk changes; High implies Normal", () => {
    expect(validateSwitchList([]).ok).toBe(false);
    expect(validateSwitchList([{ module: "zztest", normal: true, high: false }]).ok).toBe(false);
    expect(validateSwitchList([{ module: "hr", normal: true, high: false }, { module: "hr", normal: false, high: false }]).ok).toBe(false);
    expect(validateSwitchList([{ module: "hr", normal: "yes", high: false }]).ok).toBe(false);
    expect(validateSwitchList([{ module: "@notes", normal: true, high: true }]).ok).toBe(false);
    expect(validateSwitchList([{ module: "hr", normal: false, high: true }])).toEqual({ ok: true, list: [{ module: "hr", normal: true, high: true }] });
  });

  it("writes only what changes, in one transaction, on the same keys as the single switches", async () => {
    const t = settingsDb({ [moduleSwitchKey("hr", false)]: "true" });
    const changes = await applySwitchList(t.db, [{ module: "hr", normal: true, high: true }, { module: "@mail-reply", normal: true, high: false }], true);
    expect(changes.map((c) => c.key).sort()).toEqual([ACTIONS_KEY, ACTION_SWITCH_KEYS.mail_reply, moduleSwitchKey("hr", true)].sort());
    expect(t.batches()).toBe(1);
    expect(t.kv.get(moduleSwitchKey("hr", true))).toBe("true");
    const plan = await readPlan(t.db);
    expect(plan.main).toBe(true);
    expect(plan.rows.find((r) => r.module === "hr")?.level).toBe("high");
    expect(plan.rows.find((r) => r.module === "@mail-reply")?.level).toBe("normal");
    expect(await applySwitchList(t.db, [{ module: "hr", normal: true, high: true }])).toEqual([]);
    expect(t.batches()).toBe(1);
  });

  it("GET / POST /admin/switch-plan: Super Admin only; a preset sets every row and the main switch, one audit row per change", async () => {
    const t = settingsDb();
    expect((await appAs(staff, t.db)("GET", "/admin/switch-plan")).status).toBe(403);
    expect((await appAs(staff, t.db)("POST", "/admin/switch-plan", { preset: "full" })).status).toBe(403);
    expect(t.kv.size).toBe(0);
    const req = appAs(admin, t.db);
    const got = (await (await req("GET", "/admin/switch-plan")).json()) as { success: boolean; data: { preset: string; main: boolean } };
    expect(got).toMatchObject({ success: true, data: { preset: "read", main: false } });
    expect((await req("POST", "/admin/switch-plan", { preset: "zztest" })).status).toBe(400);
    expect((await req("POST", "/admin/switch-plan", { switches: [{ module: "zztest", normal: true, high: false }] })).status).toBe(400);
    const res = await req("POST", "/admin/switch-plan", { preset: "full" });
    expect(res.status).toBe(200);
    const out = (await res.json()) as { success: boolean; data: { changed: number; plan: { preset: string; main: boolean } } };
    expect(out.data.plan).toMatchObject({ preset: "full", main: true });
    expect(out.data.changed).toBe(t.audits.length);
    const back = (await (await req("POST", "/admin/switch-plan", { preset: "read" })).json()) as { data: { plan: { preset: string; main: boolean } } };
    expect(back.data.plan).toMatchObject({ preset: "read", main: true });
  });
});

describe("switchTierOf: a stored proposal can raise the tier, never lower it", () => {
  it("high when proposed high even if the body now reads normal; the body can still raise a normal proposal", () => {
    const hit = matchRoute("PATCH", "/api/fleet-maintenance/breakdowns/101");
    expect(hit?.route.tier).toBe("normal");
    if (!hit) return;
    expect(switchTierOf(hit.route, { body: { notes: "ZZTEST" }, tier: "normal" }).tier).toBe("normal");
    expect(switchTierOf(hit.route, { body: { notes: "ZZTEST" }, tier: "high" }).tier).toBe("high");
    expect(switchTierOf(hit.route, { body: { notes: "ZZTEST" }, tier: "normal", gateTier: "high" }).tier).toBe("high");
    expect(switchTierOf(hit.route, { body: { status: "CANCELLED" }, tier: "normal" }).tier).toBe("high");
  });
});

describe("the switch plan is never reachable by the AI, and only from the admin's own login", () => {
  it("an AI Connector session or a view-as session is refused and writes nothing", async () => {
    const t = settingsDb();
    expect((await appAs(admin, t.db, "mcp")("POST", "/admin/switch-plan", { preset: "full" })).status).toBe(403);
    expect((await appAs({ ...admin, impersonator: { id: 2, email: "zztest-boss@houzs.test", name: "ZZTEST Boss" } }, t.db)("POST", "/admin/switch-plan", { preset: "full" })).status).toBe(403);
    expect((await appAs(admin, t.db, "mcp")("GET", "/admin/switch-plan")).status).toBe(403);
    expect(t.kv.size).toBe(0);
    expect(t.audits).toEqual([]);
  });

  it("not a write route the connector can propose or arm", async () => {
    expect(matchRoute("POST", "/api/mcp-admin/admin/switch-plan")?.route.tier).toBe("never");
    expect(routeWritable("POST", "/api/mcp-admin/admin/switch-plan")).toBe(false);
    const filed: unknown[] = [];
    const out = await proposeRouteChange(
      {
        user: admin as unknown as AuthUser,
        read: async () => ({ ok: true, status: 200, value: {} }),
        switches: async () => ({ master: true, modules: {} }),
        twin: async () => ({ state: "none" }), createPending: async (p) => {
          filed.push(p);
          return "mcpx_1";
        },
        finish: async () => undefined,
        write: async () => ({ status: 500, body: null }),
        audit: async () => undefined,
        now: () => 0,
        approvalsUrl: () => "https://zztest.invalid",
      },
      { method: "POST", path: "/api/mcp-admin/admin/switch-plan", body: { preset: "full" }, company: null, beforePath: null, title: null },
    );
    expect(out.isError).toBe(true);
    expect(filed).toEqual([]);
  });
});

describe("only a Super Admin (*) sets what the AI may do, from their own login (owner rule 2026-12-17)", () => {
  const writes: [string, Record<string, unknown>][] = [
    ["/admin/switch-plan", { preset: "full" }],
    ["/admin/modules", { module: "fleet", high: false, enabled: true }],
    ["/admin/actions", { enabled: true }],
  ];
  it("an ai_connector.manage-only admin, a view-as session and an AI token get 403 and write nothing", async () => {
    const t = settingsDb();
    const viewAs = { ...admin, impersonator: { id: 3, email: "zztest-boss@houzs.test", name: "ZZTEST Boss" } };
    for (const [path, body] of writes) {
      expect((await appAs(connectorAdmin, t.db)("POST", path, body)).status, `manage-only ${path}`).toBe(403);
      expect((await appAs(viewAs, t.db)("POST", path, body)).status, `view-as ${path}`).toBe(403);
      expect((await appAs(admin, t.db, "mcp")("POST", path, body)).status, `AI token ${path}`).toBe(403);
    }
    expect((await appAs(connectorAdmin, t.db)("GET", "/admin/switch-plan")).status).toBe(403);
    expect(t.kv.size).toBe(0);
  });

  it("a Super Admin gets 200", async () => {
    const t = settingsDb();
    for (const [path, body] of writes) expect((await appAs(admin, t.db)("POST", path, body)).status, path).toBe(200);
    expect((await appAs(admin, t.db)("GET", "/admin/switch-plan")).status).toBe(200);
  });
});
