import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env } from "../types";

vi.mock("../middleware/auth", () => ({
  requirePermission: () => async (_c: unknown, next: () => Promise<void>) => next(),
}));

const { default: perf } = await import("./systemHealthPerf");

const app = new Hono<{ Bindings: Env }>().route("/", perf);
type Body = {
  configured: boolean; ok?: boolean; error?: string; needs?: string[]; egress?: unknown[];
  windows: Record<"7d", { slowest: Array<{ route: string }>; busiest: Array<{ route: string }>; writesByCompany: unknown[] }>;
};
const read = async (env: Partial<Env>) => {
  const res = await app.request("/perf", {}, env as Env);
  return { status: res.status, body: (await res.json()) as Body };
};
const SET = { AE_QUERY_TOKEN: "test-token", CF_ACCOUNT_ID: "acc" };

const route = (name: string, n: number, p95: number, over: number) => ({
  method: "GET", route: name, n: String(n), p50: 100, p95, p99: p95, max_ms: p95, over_slow: String(over),
  total_ms: n * 100, db_pts: "0", db_ms_sum: 0, db_n_sum: 0,
});

afterEach(() => vi.unstubAllGlobals());

describe("GET /perf", () => {
  it("answers 200 and names what is missing, without calling Cloudflare", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await read({})).toEqual({ status: 200, body: { configured: false, needs: ["AE_QUERY_TOKEN", "CF_ACCOUNT_ID"] } });
    expect((await read({ CF_ACCOUNT_ID: "acc" })).body.needs).toEqual(["AE_QUERY_TOKEN"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("ranks slowest and busiest routes and counts the share over 3 s", async () => {
    const fetchSpy = vi.fn(async (_url: string, init: RequestInit) => {
      const sql = String(init.body);
      const data = sql.includes("index1 = 'egress'")
        ? [{ host: "api.resend.com", n: "4", failures: "1", total_ms: 2000, max_ms: 900 }]
        : sql.includes("count() AS points")
        ? [{ n: "1000", points: "90", first_at: "a", last_at: "b" }]
        : sql.includes("blob6 AS company")
          ? [{ ...route("/api/x", 30, 900, 0), method: "POST", company: "2" }]
          : [route("/api/busy", 900, 200, 0), route("/api/slow", 90, 5000, 30), route("/api/rare", 10, 9000, 10)];
      return new Response(JSON.stringify({ data }));
    });
    vi.stubGlobal("fetch", fetchSpy);
    const { body } = await read(SET);
    expect(fetchSpy).toHaveBeenCalledTimes(7);
    expect(fetchSpy.mock.calls[0]![0]).toBe("https://api.cloudflare.com/client/v4/accounts/acc/analytics_engine/sql");
    const week = body.windows["7d"];
    expect(week).toMatchObject({ requests: 1000, slowRequests: 40, slowSharePct: 4 });
    expect(week.slowest.map((r) => r.route)).toEqual(["/api/slow", "/api/busy"]);
    expect(week.busiest[0]!.route).toBe("/api/busy");
    expect(week.writesByCompany[0]).toMatchObject({ company: "2", method: "POST" });
    expect(body.egress).toEqual([{ host: "api.resend.com", n: 4, failures: 1, avg: "500", max: "900" }]);
    expect(JSON.stringify(body)).not.toContain("test-token");
  });

  it("says in words when the token is refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("denied", { status: 403 })));
    const { status, body } = await read(SET);
    expect(status).toBe(200);
    expect(body).toMatchObject({ configured: true, ok: false });
    expect(body.error).toContain("Account Analytics: Read");
  });
});
