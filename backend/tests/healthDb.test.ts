import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const pg = vi.hoisted(() => ({ query: vi.fn(), end: vi.fn(), rest: vi.fn() }));

vi.mock("../src/db/pg", () => ({
  resolveDatabaseUrl: () => "postgres://test",
  getSql: () => Object.assign((s: TemplateStringsArray) => pg.query(s.join("")), { end: pg.end }),
}));
vi.mock("../src/db/supabase", () => ({
  getSupabaseService: () => ({
    from: () => ({ select: () => ({ limit: () => ({ abortSignal: () => pg.rest() }) }) }),
  }),
}));

import { HEALTH_DB_TIMEOUT_MS, healthDb } from "../src/services/healthDb";

const app = new Hono();
app.get("/health/db", healthDb as never);

async function answer() {
  const res = await app.request("/health/db", {}, {});
  return { status: res.status, cache: res.headers.get("Cache-Control"), body: (await res.json()) as Record<string, unknown> };
}

describe("GET /health/db", () => {
  beforeEach(() => {
    pg.query.mockReset().mockResolvedValue([{}]);
    pg.end.mockReset().mockResolvedValue(undefined);
    pg.rest.mockReset().mockResolvedValue({ error: null });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test("200 when both ways answer, asking now()", async () => {
    const r = await answer();
    expect(r.status).toBe(200);
    expect(r.cache).toBe("no-store");
    expect(r.body).toEqual({ ok: true, db_ms: expect.any(Number) });
    expect(pg.query).toHaveBeenCalledWith("select now()");
    expect(pg.end).toHaveBeenCalled();
  });

  test("503 without details when Postgres fails", async () => {
    pg.query.mockRejectedValue(new Error("connect failed at some-host"));
    const r = await answer();
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ ok: false, db_ms: expect.any(Number) });
  });

  test("503 when REST returns an error", async () => {
    pg.rest.mockResolvedValue({ error: { message: "relation missing" } });
    const r = await answer();
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ ok: false, db_ms: expect.any(Number) });
  });

  test("503 after the deadline when the connection hangs", async () => {
    vi.useFakeTimers();
    pg.query.mockReturnValue(new Promise(() => {}));
    const pending = answer();
    await vi.advanceTimersByTimeAsync(HEALTH_DB_TIMEOUT_MS);
    const r = await pending;
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ ok: false, db_ms: HEALTH_DB_TIMEOUT_MS });
    expect(vi.getTimerCount()).toBe(0);
  });
});
