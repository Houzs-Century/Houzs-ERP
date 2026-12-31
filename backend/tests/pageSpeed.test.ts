import { Hono } from "hono";
import { afterEach, describe, expect, test, vi } from "vitest";
import pageSpeed from "../src/routes/pageSpeed";

const ENV = { IT_HUB_URL: "https://hub.example/", IT_HUB_API_KEY_HOUZS: "hub_hc_test-key", IT_HUB_API_KEY_2990: "hub_2990_test-key" };
const PERSON = { id: 42, email: "person@houzs.test", name: "Test Person" };
const ROW = { page: "/scm/grns/:id", device: "desktop", n: 3, total_ms: 5200, worst_ms: 3100, slow_n: 1, stuck_n: 0 };

type Call = { url: string; headers: Headers; body: unknown };

function fakeHub(answer: () => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: unknown, init: RequestInit = {}) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    return answer();
  });
  return calls;
}

async function post(body: unknown, { user = PERSON as unknown, env = ENV as Record<string, string>, company = "HOUZS" } = {}) {
  const app = new Hono();
  app.use("*", async (c: any, next: any) => {
    c.set("user", user);
    c.set("companyCode", company);
    await next();
  });
  app.route("/api/page-speed", pageSpeed);
  const waited: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => { waited.push(p); }, passThroughOnException: () => {}, props: {} };
  const res = await app.request(
    "/api/page-speed",
    { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) },
    env,
    ctx,
  );
  await Promise.all(waited);
  return res;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/page-speed", () => {
  test("passes the rows on under the session's person, never the body's", async () => {
    const calls = fakeHub(() => new Response('{"ok":true}', { status: 201 }));
    const res = await post({ person: { key: "1", name: "Someone Else" }, rows: [{ ...ROW, extra: "dropped" }] });
    expect(res.status).toBe(204);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://hub.example/api/v1/sys/page-speed");
    expect(calls[0].headers.get("Authorization")).toBe("Bearer hub_hc_test-key");
    expect(calls[0].headers.get("X-Reporter-Id")).toBeNull();
    expect(calls[0].body).toEqual({ person: { key: "42", name: "Test Person" }, rows: [ROW] });
  });

  test("passes on where the time went, and refuses a part that is not a whole number", async () => {
    const calls = fakeHub(() => new Response("{}", { status: 201 }));
    const parts = { server_ms: 900, network_ms: 2000, code_ms: 500, slow_ms: 3100, slow_server_ms: 400, slow_network_ms: 1500, slow_code_ms: 300 };
    expect((await post({ rows: [{ ...ROW, parts: { ...parts, url: "/secret" } }] })).status).toBe(204);
    expect(calls[0].body).toMatchObject({ rows: [{ ...ROW, parts }] });
    expect(JSON.stringify(calls[0].body)).not.toContain("secret");
    expect((await post({ rows: [{ ...ROW, parts: { ...parts, code_ms: "1" } }] })).status).toBe(400);
  });

  test("someone viewing as another person is counted under their own name", async () => {
    const calls = fakeHub(() => new Response("{}", { status: 201 }));
    await post({ rows: [ROW] }, { user: { ...PERSON, impersonator: { id: 7, email: "viewer@houzs.test", name: "Test Viewer" } } });
    expect(calls[0].body).toMatchObject({ person: { key: "7", name: "Test Viewer" } });
  });

  test("uses the active company's key", async () => {
    const calls = fakeHub(() => new Response("{}", { status: 201 }));
    await post({ rows: [ROW] }, { company: "2990" });
    expect(calls[0].headers.get("Authorization")).toBe("Bearer hub_2990_test-key");
  });

  test("an unsigned or service caller is refused", async () => {
    const calls = fakeHub(() => new Response("{}"));
    expect((await post({ rows: [ROW] }, { user: null })).status).toBe(401);
    expect((await post({ rows: [ROW] }, { user: { id: 0, name: "Service" } })).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  test("the requests behind the pages go on too, also without a page, and only their own fields", async () => {
    const calls = fakeHub(() => new Response("{}", { status: 201 }));
    const slow = { page: "/scm/grns/:id", device: "desktop", path: "/api/scm/grns/:id", slow_n: 1, failed_n: 0, worst_ms: 4200 };
    const requests = { n: 40, over_1500: 2, over_2000: 1, failed_n: 0, slow: [slow] };
    expect((await post({ rows: [], requests: { ...requests, extra: "x", slow: [{ ...slow, query: "x" }] } })).status).toBe(204);
    expect(calls[0].body).toEqual({ person: { key: "42", name: "Test Person" }, rows: [], requests });
    expect((await post({ rows: [ROW], requests: { ...requests, n: -1 } })).status).toBe(400);
    expect((await post({ rows: [ROW], requests: { ...requests, slow: [{ ...slow, path: "x" }] } })).status).toBe(400);
  });

  test("bad rows are refused and nothing is passed on", async () => {
    const calls = fakeHub(() => new Response("{}"));
    const bad = [
      "not json",
      {},
      { rows: [] },
      { rows: Array.from({ length: 101 }, () => ROW) },
      { rows: [{ ...ROW, page: "orders" }] },
      { rows: [{ ...ROW, page: "/" + "a".repeat(120) }] },
      { rows: [{ ...ROW, device: "tablet" }] },
      { rows: [{ ...ROW, n: -1 }] },
      { rows: [{ ...ROW, total_ms: 1.5 }] },
    ];
    for (const body of bad) expect((await post(body)).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    expect(calls).toHaveLength(0);
  });

  test("hub down, refusing or not configured still answers success, once, with one warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const down = fakeHub(() => Promise.reject(new Error("offline")));
    expect((await post({ rows: [ROW] })).status).toBe(204);
    expect(down).toHaveLength(1);
    const refusing = fakeHub(() => new Response("{}", { status: 401 }));
    expect((await post({ rows: [ROW] })).status).toBe(204);
    expect(refusing).toHaveLength(1);
    expect((await post({ rows: [ROW] }, { env: {} })).status).toBe(204);
    expect(refusing).toHaveLength(1);
    expect(warn.mock.calls.filter((call) => String(call[0]).startsWith("[page-speed]"))).toHaveLength(3);
  });
});
