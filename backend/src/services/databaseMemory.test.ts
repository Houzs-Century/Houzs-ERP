import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";

const db = vi.hoisted(() => ({ opened: 0, closed: 0, answer: (): Promise<unknown> => Promise.resolve([]) }));
vi.mock("../db/pg", () => ({
  resolveDatabaseUrl: () => "postgres://test",
  getSql: () => {
    db.opened++;
    return { begin: () => db.answer(), end: async () => { db.closed++; } };
  },
}));

import { memoryNow, memoryVerdict, parseMemory, recordDatabaseMemory, statementShape, type MemorySample } from "./databaseMemory";

const GB = 1024 ** 3;
const metrics = (availableGb: number, swapFreeGb: number) => `
# HELP node_memory_MemTotal_bytes Memory information field MemTotal_bytes.
node_memory_MemTotal_bytes{service_type="pooler"} 1
node_memory_MemTotal_bytes{service_type="db"} ${2 * GB}
node_memory_MemAvailable_bytes{service_type="db"} ${availableGb * GB}
node_memory_SwapTotal_bytes{service_type="db"} ${GB}
node_memory_SwapFree_bytes{service_type="db"} ${swapFreeGb * GB}
node_load1{service_type="db"} 1.25
node_load15{service_type="db"} 9
pg_stat_database_num_backends{datname="a",service_type="db"} 30
pg_stat_database_num_backends{datname="b",service_type="db"} 4
`;
const CALM = metrics(1, 0.9);
const TIGHT = metrics(1, 0.2);

const MARK = Date.parse("2026-12-28T04:37:00Z");
const MINUTE = 60_000;

function fakeEnv() {
  const kept = new Map<string, { value: string; ttl: number | undefined }>();
  const env = {
    SUPABASE_URL: "https://zztest.supabase.co/",
    SUPABASE_SERVICE_ROLE_KEY: "test-key",
    SESSION_CACHE: {
      get: async (key: string) => (kept.has(key) ? JSON.parse(kept.get(key)!.value) : null),
      put: async (key: string, value: string, o?: { expirationTtl?: number }) => void kept.set(key, { value, ttl: o?.expirationTtl }),
    },
  } as unknown as Env;
  return { env, kept, latest: () => JSON.parse(kept.get("dbmem:latest")!.value) as MemorySample };
}

const fetchSpy = vi.fn();
const SESSIONS = [{
  groups: JSON.stringify([{ account: "postgres", app: "Hyperdrive", state: "active", count: 5 }]),
  longest: JSON.stringify({ seconds: 12.4, account: "postgres", app: "Hyperdrive", query: "SELECT * FROM t WHERE name = 'Zz Test'" }),
}];

beforeEach(() => {
  Object.assign(db, { opened: 0, closed: 0, answer: () => Promise.resolve(SESSIONS) });
  fetchSpy.mockReset().mockImplementation(async () => new Response(CALM));
  vi.stubGlobal("fetch", fetchSpy);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("parseMemory", () => {
  it("reads the database server's own figures", () => {
    expect(parseMemory(TIGHT)).toEqual({
      ok: true, totalBytes: 2 * GB, availableBytes: GB, swapTotalBytes: GB, swapUsedBytes: GB - 0.2 * GB, load1: 1.25, connections: 34,
    });
  });

  it("is not measured when a memory figure is missing, never zero", () => {
    expect(parseMemory(CALM.replace(/node_memory_SwapFree.*/, ""))).toMatchObject({ ok: false });
    expect(parseMemory("<html>sign in</html>")).toMatchObject({ ok: false });
  });
});

describe("memoryVerdict", () => {
  const m = { ok: true as const, totalBytes: 100, availableBytes: 50, swapTotalBytes: 100, swapUsedBytes: 0, load1: null, connections: null };
  it("warns above 70% swap used or below 10% memory free", () => {
    expect(memoryVerdict({ ...m, swapUsedBytes: 70 })).toBe("ok");
    expect(memoryVerdict({ ...m, swapUsedBytes: 71 })).toBe("warning");
    expect(memoryVerdict({ ...m, availableBytes: 10 })).toBe("ok");
    expect(memoryVerdict({ ...m, availableBytes: 9 })).toBe("warning");
    expect(memoryVerdict({ ...m, swapTotalBytes: 0 })).toBe("ok");
  });
});

describe("statementShape", () => {
  it("keeps the tables and columns and drops every value", () => {
    expect(statementShape(`SELECT "Qty", t1.x /* for Zz */ FROM scm.t1 -- Zz\n WHERE name = 'O''Zz' AND no = E'Z\\'z' AND n > 12.50 AND id IN (1, 2,3) AND b = $2 AND c = $x$Zz$x$`))
      .toBe('SELECT "Qty", t1.x FROM scm.t1 WHERE name = ? AND no = ? AND n > ? AND id IN (?, ...) AND b = $2 AND c = ?');
  });

  it("drops a value that was cut off half way", () => {
    expect(statementShape("SELECT 1 FROM t WHERE name = 'Zz Te")).toBe("SELECT ? FROM t WHERE name = ?");
    expect(statementShape("SELECT 1 FROM t WHERE name = E'O\\'Zz Te\\")).toBe("SELECT ? FROM t WHERE name = ?");
    expect(statementShape("SELECT 1 FROM t WHERE name = $a$Zz Te")).toBe("SELECT ? FROM t WHERE name = ?");
  });
});

describe("recordDatabaseMemory", () => {
  it("records every five minutes while calm, for four days", async () => {
    const { env, kept, latest } = fakeEnv();
    expect(await recordDatabaseMemory(env, MARK)).toBe(true);
    for (let i = 1; i < 5; i++) expect(await recordDatabaseMemory(env, MARK + i * MINUTE)).toBe(false);
    expect(await recordDatabaseMemory(env, MARK + 5 * MINUTE)).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect([...kept.keys()].sort()).toEqual(["dbmem:at:2026-12-28T04:37", "dbmem:at:2026-12-28T04:42", "dbmem:latest"]);
    expect([...kept.values()].every((k) => k.ttl === 4 * 86_400)).toBe(true);
    expect(latest()).toMatchObject({
      tight: false,
      sessions: {
        groups: [{ account: "postgres", app: "Hyperdrive", state: "active", count: 5 }],
        longest: { seconds: 12, shape: "SELECT * FROM t WHERE name = ?" },
      },
    });
    expect(JSON.stringify([...kept.values()])).not.toContain("Zz Test");
  });

  it("asks only this project's metrics address, with the key it already holds and a time limit", async () => {
    await recordDatabaseMemory(fakeEnv().env, MARK);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://zztest.supabase.co/customer/v1/privileged/metrics");
    expect(init.headers).toEqual({ Authorization: `Basic ${btoa("service_role:test-key")}` });
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("records every minute while tight, and goes on when the server then stops answering", async () => {
    const { env, latest } = fakeEnv();
    fetchSpy.mockImplementation(async () => new Response(TIGHT));
    await recordDatabaseMemory(env, MARK);
    expect(latest().tight).toBe(true);
    fetchSpy.mockRejectedValue(new Error("timed out"));
    expect(await recordDatabaseMemory(env, MARK + MINUTE)).toBe(true);
    expect(latest()).toMatchObject({ tight: true, memory: { ok: false } });
    fetchSpy.mockImplementation(async () => new Response(CALM));
    expect(await recordDatabaseMemory(env, MARK + 2 * MINUTE)).toBe(true);
    expect(await recordDatabaseMemory(env, MARK + 3 * MINUTE)).toBe(false);
  });

  it("gives up on a frozen database, closes the connection, and leaves it alone until the next five-minute mark", async () => {
    const { env, latest } = fakeEnv();
    fetchSpy.mockImplementation(async () => new Response(TIGHT));
    db.answer = () => new Promise(() => undefined);
    const late = new AbortController();
    const limits = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => late.signal);
    const run = recordDatabaseMemory(env, MARK);
    await vi.waitFor(() => expect(db.opened).toBe(1));
    late.abort();
    expect(await run).toBe(true);
    expect(latest()).toMatchObject({ tight: true, memory: { ok: true }, sessions: null });
    expect(db.closed).toBe(1);
    limits.mockRestore();
    db.answer = () => Promise.resolve(SESSIONS);

    await recordDatabaseMemory(env, MARK + MINUTE);
    expect(db.opened).toBe(1);
    await recordDatabaseMemory(env, MARK + 5 * MINUTE);
    expect(db.opened).toBe(2);
  });

  it("does nothing where there is nowhere to keep the record", async () => {
    expect(await recordDatabaseMemory({} as Env, MARK)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("memoryNow", () => {
  const memory = parseMemory(TIGHT);
  const sample: MemorySample = { at: new Date(MARK).toISOString(), tight: true, memory, sessions: null };
  it("gives the figures", () => {
    expect(memoryNow(sample, MARK + 15 * MINUTE)).toMatchObject({ ok: true, verdict: "warning", leftPercent: 50, swapUsedPercent: 80 });
  });
  it("is not measured with no record, an old record or a refused read", () => {
    expect(memoryNow(null, MARK)).toMatchObject({ ok: false });
    expect(memoryNow(sample, MARK + 16 * MINUTE)).toMatchObject({ ok: false });
    expect(memoryNow({ ...sample, memory: { ok: false, error: "refused" } }, MARK)).toEqual({ ok: false, error: "refused" });
  });
});
