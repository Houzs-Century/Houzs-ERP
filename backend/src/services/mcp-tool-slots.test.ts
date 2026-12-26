import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { assertUniqueToolNames, slotDepsOf, SQL_READ_AREAS, toolRegistry, type SlotDeps } from "./mcp-tool-slots";
import { MCP_TOOLS, TOOL_REGISTRY } from "../routes/mcp";
import mcpAdminRoutes from "../routes/mcpAdmin";
import { approvalsRoutes } from "../routes/mcpAdmin-approvals";
import { alertsRoutes } from "../routes/mcpAdmin-alerts";
import { qualityRoutes } from "../routes/mcpAdmin-quality";
import { writeRoutes } from "../routes/mcpAdmin-write";
import { WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import type { AuthUser } from "./auth";
import type { ModuleSwitches, PendingAction } from "./mcp-store";

const ZZ_DEPS = { company: null, origin: "https://zztest.invalid", today: "2026-12-17", now: 0 } as unknown as SlotDeps;
const ok = async () => ({ text: "ZZTEST ok", isError: false, status: 200, note: "", target: "zz" });
const def = (name: string) => ({ name, description: "ZZTEST", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, openWorldHint: false } });

describe("AI Connector work-area slots", () => {
  it("lists a registered tool after the built-in tools and finds its runner", async () => {
    const reg = toolRegistry();
    reg.tool(def("zztest_tool"), ok);
    expect(reg.tools.map((t) => t.name)).toEqual(["zztest_tool"]);
    expect(reg.runnerOf("nope")).toBeUndefined();
    const out = await reg.runnerOf("zztest_tool")?.(ZZ_DEPS, "zztest_tool", {});
    expect(out?.text).toBe("ZZTEST ok");
    expect(() => reg.tool(def("zztest_tool"), ok)).toThrow(/twice/);
  });

  it("a name a built-in tool already uses throws at registration; the final list has unique names", () => {
    const slotNames = new Set(TOOL_REGISTRY.tools.map((t) => t.name));
    const builtIn = MCP_TOOLS.map((t) => t.name).filter((n) => !slotNames.has(n));
    const reg = toolRegistry(builtIn);
    expect(() => reg.tool(def("show_me"), ok)).toThrow(/built-in/);
    expect(reg.tools).toEqual([]);
    expect(new Set(MCP_TOOLS.map((t) => t.name)).size).toBe(MCP_TOOLS.length);
    expect(() => assertUniqueToolNames([{ name: "a" }, { name: "a" }])).toThrow(/twice/);
  });

  it("every registered tool is listed and dispatchable, and the four slot routers are mounted under /api/mcp-admin", () => {
    for (const t of TOOL_REGISTRY.tools) {
      expect(MCP_TOOLS.some((x) => x.name === t.name)).toBe(true);
      expect(TOOL_REGISTRY.runnerOf(t.name)).toBeTypeOf("function");
    }
    const mounted = new Set(mcpAdminRoutes.routes.map((r) => `${r.method} ${r.path}`));
    for (const r of [writeRoutes, approvalsRoutes, alertsRoutes, qualityRoutes]) for (const x of r.routes) expect(mounted.has(`${x.method} ${x.path}`)).toBe(true);
  });
});

describe("a slot tool cannot change anything outside propose -> confirm / Approve (review of #6607)", () => {
  const user = { id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: ["*"], permissions_set: new Set(["*"]), page_access: {}, company: "HOUZS" } as unknown as AuthUser;
  const ALL_ON: ModuleSwitches = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }]));

  function routeDeps(seen: { writes: string[]; rows: PendingAction[] }): RouteWriteDeps {
    return {
      user,
      read: async () => ({ ok: true, status: 200, value: {} }),
      switches: async () => ({ master: true, modules: ALL_ON }),
      twin: async () => ({ state: "none" }), createPending: async (payload, summary) => {
        seen.rows.push({ id: `mcpx_${seen.rows.length + 1}`, kind: "route", payload, summary });
        return `mcpx_${seen.rows.length}`;
      },
      finish: async () => undefined,
      write: async (_id, method, path) => {
        seen.writes.push(`${method} ${path}`);
        return { status: 200, body: { ok: true } };
      },
      audit: async () => undefined,
      now: () => Date.parse("2026-12-17T00:00:00Z"),
      approvalsUrl: () => "https://zztest.invalid/system/ai-connector",
    };
  }

  it("SlotDeps carries no write, createPending, finish or switches: only the person, reads and propose()", () => {
    const seen = { writes: [] as string[], rows: [] as PendingAction[] };
    const smuggled = { ...ZZ_DEPS, user, read: async () => ({ ok: true as const, status: 200, value: {} }), write: () => undefined, createPending: () => undefined, route: routeDeps(seen) };
    const deps = slotDepsOf(smuggled, routeDeps(seen));
    expect(Object.keys(deps).sort()).toEqual(["company", "now", "origin", "propose", "proposeUpload", "read", "today", "user"]);
  });

  it("propose() on a normal and on a high-risk route files a pending proposal and runs nothing", async () => {
    const seen = { writes: [] as string[], rows: [] as PendingAction[] };
    const reg = toolRegistry();
    reg.tool(def("zztest_write"), async (deps, _n, args) => deps.propose({ method: "POST", path: String(args.path), body: args.body, company: "HOUZS", beforePath: null, title: null }));
    const run = reg.runnerOf("zztest_write");
    const base = { ...ZZ_DEPS, user, read: async () => ({ ok: true as const, status: 200, value: {} }) };
    const normal = await run?.(slotDepsOf(base, routeDeps(seen)), "zztest_write", { path: "/api/assr/creditors/create", body: { company_name: "ZZTEST" } });
    const high = await run?.(slotDepsOf(base, routeDeps(seen)), "zztest_write", { path: "/api/hr/advances", body: { amountSen: 100, date: "2026-12-17", employeeId: 1, note: "ZZTEST" } });
    expect(normal?.isError).toBe(false);
    expect(high?.isError).toBe(false);
    expect(JSON.parse(String(high?.text)).tier).toBe("high");
    expect(seen.rows).toHaveLength(2);
    expect(seen.writes).toEqual([]);
  });
});

describe("tools from the write and approvals areas are never marked read-only", () => {
  it("records the area a tool was registered from", () => {
    const reg = toolRegistry();
    reg.scoped("write").tool({ ...def("zztest_change"), annotations: { readOnlyHint: false, openWorldHint: false } }, ok);
    reg.scoped("quality").tool(def("zztest_check"), ok);
    expect(reg.areaOf("zztest_change")).toBe("write");
    expect(reg.areaOf("zztest_check")).toBe("quality");
    expect(reg.areaOf("nope")).toBeUndefined();
  });
});

describe("sqlRead only for the proactive and quality areas", () => {
  it("approvals, write and an unknown area get undefined; proactive and quality get the reader", async () => {
    const base = { user: {} as unknown as AuthUser, company: null, origin: "https://zztest.invalid", today: "2026-12-17", now: 0, read: async () => ({ ok: true as const, status: 200, value: {} }) };
    const route = {} as unknown as RouteWriteDeps;
    const reader = async () => [{ zz: 1 }];
    expect(slotDepsOf(base, route, "approvals", reader).sqlRead).toBeUndefined();
    expect(slotDepsOf(base, route, "write", reader).sqlRead).toBeUndefined();
    expect(slotDepsOf(base, route, undefined, reader).sqlRead).toBeUndefined();
    expect(await slotDepsOf(base, route, "proactive", reader).sqlRead?.("SELECT 1")).toEqual([{ zz: 1 }]);
    expect(slotDepsOf(base, route, "quality", reader).sqlRead).toBe(reader);
    expect([...SQL_READ_AREAS].sort()).toEqual(["proactive", "quality"]);
  });
});

describe("a slot tool that writes is listed only while the master switch is on, as confirm_action is", () => {
  it("master off hides it; master on lists it; a read-only slot tool is listed either way", async () => {
    const { visibleTools } = await import("./mcp-round4c");
    const reg = toolRegistry([]);
    reg.scoped("write").tool({ name: "zztest_propose_thing", description: "ZZTEST", inputSchema: { type: "object" }, annotations: { readOnlyHint: false, openWorldHint: false } }, ok);
    reg.scoped("quality").tool({ name: "zztest_read_thing", description: "ZZTEST", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, openWorldHint: false } }, ok);
    const user = { id: 9, permissions: ["*"], permissions_set: new Set(["*"]), page_access: {} } as unknown as Parameters<typeof visibleTools>[1];
    const names = (master: boolean) => visibleTools(reg.tools, user, { master, mail_reply: false, note: false }, reg.isWrite).map((t) => t.name);
    expect(names(false)).toEqual(["zztest_read_thing"]);
    expect(names(true)).toEqual(["zztest_propose_thing", "zztest_read_thing"]);
    expect(TOOL_REGISTRY.tools.filter((t) => t.annotations.readOnlyHint === false).every((t) => TOOL_REGISTRY.isWrite(t.name))).toBe(true);
  });
});
