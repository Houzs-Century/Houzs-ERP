import { describe, expect, it, vi } from "vitest";
import type { AuthUser } from "../services/auth";

const state = vi.hoisted(() => ({ master: true, on: true }));
const perms = ["*"];
const USER = { id: 9, email: "zztest@houzs.test", name: "ZZTEST", status: "active", position_name: null, permissions: perms, permissions_set: new Set(perms), page_access: {}, scm_l2_configured: false } as unknown as AuthUser;

vi.mock("../services/auth", async (load) => ({ ...(await load<typeof import("../services/auth")>()), getUserById: async () => USER }));
vi.mock("../services/mcp-ratelimit", async (load) => ({ ...(await load<typeof import("../services/mcp-ratelimit")>()), rateLimitRefusal: async () => null }));
vi.mock("../services/mcp-store", async (load) => {
  const real = await load<typeof import("../services/mcp-store")>();
  return {
    ...real,
    resolveAccessToken: async () => ({ userId: 9, clientId: "zz", clientName: "zz", grantId: "g", tokenId: "t" }),
    actionSwitches: async () => ({ master: state.master, mail_reply: true, note: true }),
    moduleSwitches: async (_db: unknown, modules: readonly string[]) => Object.fromEntries(modules.map((m) => [m, { on: state.on, high: state.on }])),
  };
});

const { default: mcp } = await import("./mcp");
const nothing = { all: async () => ({ results: [] }), first: async () => null, run: async () => ({ meta: { changes: 0 } }) };
const DB = { prepare: () => ({ ...nothing, bind: () => nothing }), batch: async () => [] };

async function ask(args: Record<string, unknown>) {
  const res = await mcp.request("/", { method: "POST", headers: { authorization: "Bearer zz-test-token", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_write_actions", arguments: args } }) }, { DB }, { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} });
  const body = (await res.json()) as { result?: { content: { text: string }[]; isError?: boolean } };
  return { isError: body.result?.isError === true, text: body.result?.content[0]?.text ?? JSON.stringify(body) };
}

describe("list_write_actions through the connector's own door", () => {
  const so = { search: "mfg-sales-orders/:docNo", status: "open" };
  it("answers, and reads the switches the admin really set", async () => {
    const on = await ask(so);
    expect(on.isError, on.text.slice(0, 300)).toBe(false);
    expect(on.text).toContain("PATCH /api/scm/mfg-sales-orders/:docNo");
    expect(on.text).not.toContain("switched off by your admin");
    state.on = false;
    expect((await ask(so)).text).toContain("switched off by your admin");
    state.on = true;
    state.master = false;
    expect((await ask(so)).text).toContain("AI actions are switched off by your admin.");
    state.master = true;
  });
  it("a wrong module is an error, not an empty list", async () => {
    expect((await ask({ module: "nope" })).isError).toBe(true);
  });
});
