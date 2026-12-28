import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import { classifyPath } from "./mcp-access";
import { WRITE_CATALOG } from "./mcp-route-catalog";
import { proposeRouteChange, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import type { ActionSwitches, ModuleSwitches } from "./mcp-store";
import { closedWhy, listWriteActions, OWN_TOOL, WRITE_LIST_PAGE, type WriteAction } from "./mcp-write-list";
import { MCP_INSTRUCTIONS, MCP_TOOLS } from "../routes/mcp";

type Args = Record<string, unknown>;
const person = (perms: string[]): AuthUser =>
  ({ id: 9, email: "staff@houzs.test", name: "Staff", status: "active", position_name: "Service", permissions: perms, permissions_set: new Set(perms), page_access: {}, scm_l2_configured: false }) as unknown as AuthUser;
const ON: ModuleSwitches = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }]));
const ACTIONS: ActionSwitches = { master: true, mail_reply: true, note: true };
const OWNER = { user: person(["*"]), actions: ACTIONS, modules: ON };
const call = (args: Args, who = OWNER) => {
  const out = listWriteActions(who, args);
  const body = JSON.parse(out.isError ? '{"total":{"open":0,"closed":0}}' : out.text) as { total: { open: number; closed: number }; found?: { pages: number }; actions?: WriteAction[] };
  return { ...out, body };
};
const every = (args: Args, who = OWNER): WriteAction[] => {
  const pages = call(args, who).body.found?.pages ?? 0;
  return Array.from({ length: pages }, (_, i) => call({ ...args, page: i + 1 }, who).body.actions ?? []).flat();
};
const one = (id: string, who = OWNER): WriteAction | undefined => every({ search: id.split(" ")[1] }, who).find((a) => a.id === id);

describe("list_write_actions", () => {
  it("lists every catalogue route once, and every closed one says why", () => {
    const all = [...every({ status: "open" }), ...every({ status: "closed" })];
    expect(all.map((a) => a.id).sort()).toEqual(WRITE_CATALOG.map((r) => `${r.method} ${r.path}`).sort());
    expect(all.filter((a) => a.status === "closed" && !a.reason?.trim())).toEqual([]);
    expect(call({}).body.total.open + call({}).body.total.closed).toBe(WRITE_CATALOG.length);
  });

  it("says closed for exactly the routes propose_change turns away at the door, for a person who may do everything", async () => {
    const deps: RouteWriteDeps = {
      user: OWNER.user,
      read: async (path) => {
        const p = classifyPath(path.split("?")[0]);
        return p.ok ? { ok: true, status: 200, value: { id: 1 }, note: "", target: path } : { ok: false, status: 403, message: "blocked prefix", note: "", target: path };
      },
      switches: async () => ({ master: true, modules: ON }),
      twin: async () => ({ state: "none" }),
      createPending: async () => "mcpx_1",
      finish: async () => undefined,
      write: async () => ({ status: 500, body: null }),
      audit: async () => undefined,
      now: () => 1_000_000,
      approvalsUrl: () => "https://erp.example.com/ai-connector",
    };
    const wrong: string[] = [];
    let door = 0;
    for (const r of WRITE_CATALOG) {
      const key = `${r.method} ${r.path}`;
      if (OWN_TOOL.has(key)) continue;
      const path = r.path.replace(/:[A-Za-z_]\w*(\{([^}|]*)[^}]*\})?/g, (_m, re: string | undefined, first: string) => (re && /^[a-z-]+$/.test(first) ? first : "1")).replace("*", "x");
      const keys = r.path.includes("/so-settings/") ? path.replace(/1$/, "pos_product_remark") : path;
      const out = await proposeRouteChange(deps, { method: r.method, path: keys, body: {}, company: "HOUZS", beforePath: null, title: null });
      const shut = ["never tier", "delete", "setting not allowlisted", "no before-reader", "before-read 403", "ambiguous route", "dead end"].includes(out.note);
      if (shut) door += 1;
      if (shut !== (closedWhy(r) !== null)) wrong.push(`${key}: listed ${closedWhy(r) === null ? "open" : "closed"}, propose says ${out.note} ${out.text.slice(0, 90)}`);
    }
    expect(wrong).toEqual([]);
    expect(door).toBeGreaterThan(200);
  });

  it("every field listed is one propose_change takes, and the ones only the person may set are named apart", () => {
    const so = one("PATCH /api/pos-admin/cashiers/:id") ?? one("POST /api/pos-admin/cashiers");
    expect([...(so?.fields ?? [])]).not.toContain("pin");
    const open = every({ status: "open" });
    expect(open.filter((a) => a.notThroughAi?.some((k) => a.fields?.includes(k)))).toEqual([]);
    expect(open.filter((a) => a.notThroughAi?.length).length).toBeGreaterThan(20);
    expect(one("PATCH /api/projects/:id")?.fields ?? []).not.toContain("notion_url");
  });

  it("says what must be sent, what a setting may be, and what raises the risk", () => {
    const by = (f: (r: (typeof WRITE_CATALOG)[number]) => unknown) => WRITE_CATALOG.filter((r) => f(r) && !OWN_TOOL.has(`${r.method} ${r.path}`) && closedWhy(r) === null);
    for (const r of by((x) => x.requireKeys)) expect(one(`${r.method} ${r.path}`)?.needs, r.path).toEqual(r.requireKeys);
    for (const r of by((x) => x.requireBody)) expect(one(`${r.method} ${r.path}`)?.mustSend, r.path).toEqual(r.requireBody);
    expect(every({ search: "so-settings" }).find((a) => a.status === "open")?.onlyKeys?.length).toBeGreaterThan(0);
    const cn = one("PATCH /api/scm/consignment-notes/:id/status");
    expect(cn?.tier).toBe("high");
    const noHigh = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: false }]));
    expect(one("PATCH /api/scm/consignment-notes/:id/status", { ...OWNER, modules: noHigh })?.youNow).toContain("switched off by your admin");
    expect(every({ status: "open" }).filter((a) => a.tier === "normal" && a.highFields?.length).length).toBeGreaterThan(50);
  });

  it("a closed reason is the catalogue's own, in words a person can read", () => {
    const closed = every({ status: "closed" });
    for (const a of closed) {
      const r = WRITE_CATALOG.find((x) => `${x.method} ${x.path}` === a.id);
      expect(a.reason, a.id).toBe(r ? closedWhy(r) : "");
      expect(a.reason, a.id).toMatch(/[\w-]+ [\w-]+/);
      expect(a.reason, a.id).not.toMatch(/separate track|bearer|2990shome|beacon|\bR2\b/);
    }
    expect(one("PUT /api/users/:id/profile-pic")?.reason).not.toContain("role and status are never");
    expect(one("PATCH /api/hr/employees/:id")).toMatchObject({ status: "closed", reason: expect.stringContaining("bank") });
  });

  it("a page past the end says so, a capital letter does not matter, and the words searched are not kept in the log", () => {
    expect(call({ status: "open", page: 999 })).toMatchObject({ isError: true });
    expect(call({ status: "open", page: 999 }).text).toContain("There is no page 999");
    expect(call({ module: "Sales-Orders", status: "Open" }).isError).toBe(false);
    expect(call({ search: "Tan Ah Kow 0123456789" }).target).not.toMatch(/Tan|tan ah|0123/);
  });

  it("a password reset stays closed with its reason, and an order edit is open with its fields", () => {
    expect(one("POST /api/users/:id/reset-password")).toMatchObject({ status: "closed" });
    const so = one("PATCH /api/scm/mfg-sales-orders/:docNo");
    expect(so).toMatchObject({ status: "open", module: "sales-orders" });
    expect(so?.fields?.length).toBeGreaterThan(0);
    expect(so?.youNow).toBeUndefined();
  });

  it("a route done by its own tool is open and names a tool that exists", () => {
    const names = new Set(MCP_TOOLS.map((t) => t.name));
    for (const [id, own] of OWN_TOOL) {
      expect(names.has(own.tool.split(",")[0]), own.tool).toBe(true);
      expect(one(id), id).toMatchObject({ status: "open", tool: own.tool });
    }
  });

  it("says why this person cannot use an open one today: their role, a module switch, the high-risk switch, the kind's own switch", () => {
    const so = "PATCH /api/scm/mfg-sales-orders/:docNo";
    expect(one(so, { ...OWNER, modules: {} })?.youNow).toContain("switched off by your admin");
    expect(one(so, { ...OWNER, actions: { ...ACTIONS, master: false } })?.youNow).toBe("AI actions are switched off by your admin.");
    expect(every({ status: "open" }, { ...OWNER, user: person([]) }).filter((a) => a.youNow?.startsWith("Not available to your role")).length).toBeGreaterThan(100);
    const noHigh = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: false }]));
    expect(one("POST /api/scm/payment-vouchers/:id/files", { ...OWNER, modules: noHigh })?.youNow).toContain("high-risk switch");
    expect(one("POST /api/assr/:id/notes", { ...OWNER, actions: { ...ACTIONS, note: false } })?.youNow).toContain("Adding notes to service cases");
  });

  it("filters by module, words and status, a page at a time, and names the modules when the one asked for is not there", () => {
    const list = call({ module: "sales-orders", status: "closed" }).body.actions ?? [];
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((a) => a.module === "sales-orders" && a.status === "closed")).toBe(true);
    expect(call({ status: "open" }).body.actions).toHaveLength(WRITE_LIST_PAGE);
    expect(call({ module: "nope" })).toMatchObject({ isError: true });
    expect(call({ module: "nope" }).text).toContain("sales-orders");
    expect(call({ status: "maybe" }).isError).toBe(true);
  });

  it("is one of the connector's tools and is marked read-only", () => {
    expect(MCP_TOOLS.find((t) => t.name === "list_write_actions")?.annotations).toMatchObject({ readOnlyHint: true });
  });

  it("the standing instructions no longer tell the AI that removals and files are impossible", () => {
    expect(MCP_INSTRUCTIONS).toContain("list_write_actions");
    expect(MCP_INSTRUCTIONS).toContain("propose_attachment");
    for (const words of [MCP_INSTRUCTIONS, ...MCP_TOOLS.map((t) => t.description ?? "")]) expect(words).not.toMatch(/nothing is ever deleted|file uploads are never/i);
  });
});
