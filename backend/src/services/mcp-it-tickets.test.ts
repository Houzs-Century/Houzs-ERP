import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import itSupport from "../routes/itSupport";
import type { AuthUser } from "./auth";
import { confirmRouteAction, proposeRouteChange, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import type { PendingAction } from "./mcp-store";

const user = { id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: [], permissions_set: new Set<string>(), page_access: {} } as unknown as AuthUser;
const env = { IT_HUB_URL: "https://hub.test", IT_HUB_API_KEY_HOUZS: "zz" };
const T = "/api/it-support/tickets";

const sent: { path: string; form: Record<string, string>; reporter: string | null }[] = [];
let thread: string[] = ["IT: which month?"];
function hub(status = 201) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.replace("https://hub.test/api/v1/sys", "");
    if ((init.method ?? "GET") === "GET") return Response.json({ code: "HC-0001", title: "ZZTEST", replies: thread });
    const form = Object.fromEntries([...(init.body as FormData).entries()].map(([k, v]) => [k, String(v)]));
    sent.push({ path, form, reporter: new Headers(init.headers).get("X-Reporter-Id") });
    return Response.json(status === 201 ? { code: "HC-0002" } : { error: "zz" }, { status });
  });
}

function setup() {
  const app = new Hono<{ Variables: { user: AuthUser; companyCode: string } }>();
  app.use("*", async (c, next) => {
    c.set("user", user);
    c.set("companyCode", "HOUZS");
    await next();
  });
  app.route("/api/it-support", itSupport as unknown as Hono);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
    return { status: res.status, body: (await res.json()) as unknown };
  };
  const rows: PendingAction[] = [];
  const audits: unknown[] = [];
  const deps: RouteWriteDeps = {
    user,
    read: async (path) => {
      const r = await call("GET", path);
      return r.status === 200 ? { ok: true, status: 200, value: r.body } : { ok: false, status: r.status, message: "zz", note: "zz" };
    },
    switches: async () => ({ master: true, modules: Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: false }])) }),
    twin: async () => ({ state: "none" }),
    createPending: async (payload, summary) => {
      rows.push({ id: `zz${rows.length}`, kind: "route", payload, summary });
      return `zz${rows.length - 1}`;
    },
    finish: async () => undefined,
    write: async (_id, method, path, body) => call(method, path, body),
    audit: async (e) => void audits.push(e),
    now: () => 0,
    approvalsUrl: () => "https://zztest.invalid",
  };
  const propose = (path: string, body: Record<string, unknown>) => proposeRouteChange(deps, { method: "POST", path, body, company: "HOUZS", beforePath: null, title: null });
  return { deps, rows, audits, propose };
}

afterEach(() => {
  vi.unstubAllGlobals();
  sent.length = 0;
  thread = ["IT: which month?"];
});

describe("an IT ticket through the AI", () => {
  it("is sent after a yes in the chat, under the person's own name, and its number is given", async () => {
    hub();
    const h = setup();
    const card = await h.propose(T, { title: "ZZTEST printer", description: "no paper feed", type: "bug" });
    expect(card.isError, card.text).toBe(false);
    expect(card.text).toContain("goes to IT under your name");
    expect(sent).toEqual([]);
    const out = await confirmRouteAction(h.deps, h.rows[0], "zz", false);
    expect(out.isError, out.text).toBe(false);
    expect(out.text).toContain("New in the ERP: HC-0002.");
    expect(sent[0]).toMatchObject({ path: "/tickets", reporter: "9", form: { title: "ZZTEST printer", reporter_name: "ZZTEST Staff" } });
    expect(h.audits).toHaveLength(1);
  });
  it("a reply shows its words on the card and reaches that ticket", async () => {
    hub();
    const h = setup();
    const card = await h.propose(`${T}/HC-0001/replies`, { body: "I was looking at November" });
    expect(card.text, "the ticket is named, so a wrong code is noticed").toContain("IT ticket HC-0001 (ZZTEST)");
    expect(card.isError, card.text).toBe(false);
    expect(card.text).toContain("I was looking at November");
    const out = await confirmRouteAction(h.deps, h.rows[0], "zz", false);
    expect(out.isError, out.text).toBe(false);
    expect(sent).toEqual([{ path: "/tickets/HC-0001/replies", form: { body: "I was looking at November" }, reporter: "9" }]);
  });
  it("refuses an empty one, a file, and someone else's name", async () => {
    hub();
    const h = setup();
    for (const [path, body] of [
      [T, { description: "no title" }],
      [T, { title: "  " }],
      [T, { title: "ZZTEST", files: ["zz"] }],
      [T, { title: "ZZTEST", reporter_email: "other@houzs.test" }],
      [`${T}/HC-0001/replies`, { body: "" }],
    ] as const) expect((await h.propose(path, { ...body })).isError, JSON.stringify(body)).toBe(true);
    expect(h.rows).toEqual([]);
  });
});
