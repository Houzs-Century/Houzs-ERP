import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { fakeBucket } from "./helpers/fakeBucket";
import type { Env } from "../src/types";
import worker, { app } from "../src/index";
import { heldCounts, holdAnswer, putBackHeld, type PutBackResult } from "../src/lib/system-upgrade-held";

const TESTER = "a-long-made-up-tester-code-for-this-window";
const CHAT_KEY = "made-up-chat-key";
const SERVICE_KEY = "made-up-service-key";
const HOLD_KEY = `1:${Buffer.alloc(32, 7).toString("base64")}`;
const SCREEN = "https://erp.houzscentury.com";
const TABLET = "https://pos.2990shome.com";
const MIN = 60_000;

let n = 0;
let code = "";
let store = fakeBucket();
let state: Record<string, unknown> | null = null;
let passed = 0;
const later: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => { later.push(p); }, passThroughOnException: () => {} } as unknown as ExecutionContext;

const sha256 = async (text: string) => Buffer.from(await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("hex");
const env = (extra: Partial<Env> = {}) => ({
  POD_BUCKET: store.bucket, SYSTEM_UPGRADE_CODE: code, SYSTEM_UPGRADE_HOLD_KEYS: HOLD_KEY, CHAT_CALLBACK_KEY: CHAT_KEY, DASHBOARD_API_KEY: SERVICE_KEY, ...extra,
}) as Env;
const closing = async (startsAt: number) => ({
  changedAt: startsAt, on: true, windowId: "w", startsAt: new Date(startsAt).toISOString(), serverClosesAt: new Date(startsAt + 90_000).toISOString(),
  expectedEndAt: "2030-03-01T15:00:00.000Z", endedAt: null, note: { en: "Made-up note", zh: "" }, testerHash: await sha256(TESTER),
});
const call = (path: string, init: RequestInit = {}, extra: Partial<Env> = {}) =>
  worker.fetch(new Request(`https://api.test${path}`, init), env(extra), ctx);
const answerPost = (body: unknown, key = CHAT_KEY): RequestInit =>
  ({ method: "POST", headers: { "X-Chat-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
const box = (apply: (body: unknown, at: string) => Promise<PutBackResult>) => ({ refsOf: (body: unknown) => [(body as { ref: string }).ref], apply, calls: null });
const files = (part: string) => [...store.files].filter(([k]) => k.includes(`/${code}/${part}`));

beforeEach(async () => {
  n += 1;
  code = `G${n}-TEST`.padStart(7, "A");
  store = fakeBucket();
  passed = 0;
  state = await closing(Date.now() - 10 * MIN);
  vi.stubGlobal("fetch", async () => Response.json({ v: 1, now: new Date().toISOString(), systems: state ? { [code]: state } : {} }));
  vi.spyOn(app, "fetch").mockImplementation(async () => { passed += 1; return new Response("reached the app"); });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  later.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("while closed, nothing reaches the app", () => {
  const mounted = [...new Set(app.routes.map((r) => r.path.replaceAll("*", "x").replace(/:\w+(\{[^}]*\})?\??/g, "1")))].filter((p) => p !== "/x");
  const OPEN = new Set(["/", "/health", "/health/db", "/api/auth/status", "/api/system-upgrade/x"]);

  test("the list of doors is the real one", () => {
    expect(mounted.length).toBeGreaterThan(300);
    for (const door of ["/api/auth/login", "/api/mcp", "/api/pos-device/ping", "/api/public/do-scan/1", "/api/mail-center/inbound"]) {
      expect(mounted.some((p) => p.startsWith(door)), door).toBe(true);
    }
  });

  test("every mounted route refuses a read and a save", async () => {
    const leaked: string[] = [];
    for (const path of mounted) {
      if (OPEN.has(path) || path.startsWith("/api/public/meetings/")) continue;
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        const res = await call(path, { method });
        if (res.status !== 503 || res.headers.get("X-System-Upgrade") !== "closed") leaked.push(`${method} ${path}`);
      }
    }
    expect(leaked).toEqual([]);
    expect(passed).toBe(0);
  });

  test("the refusal is the agreed one", async () => {
    const res = await call("/api/scm/mfg-sales-orders", { method: "POST", headers: { Origin: TABLET } });
    expect(res.status).toBe(503);
    expect(Object.fromEntries(res.headers)).toMatchObject({
      "retry-after": "60", "cache-control": "no-store", "x-system-upgrade": "closed", "access-control-allow-origin": TABLET,
      "access-control-expose-headers": expect.stringContaining("X-System-Upgrade"),
    });
    const body = await res.json<{ error: string; code: string }>();
    expect(body.code).toBe("SYSTEM_UPGRADE");
    expect(body.error).toMatch(/^The system is under maintenance\. This press was not accepted\./);
    expect(body.error).not.toMatch(/[\u4e00-\u9fff]/);
    expect(JSON.stringify(body)).not.toMatch(/briefly unavailable|warming up|try again in a moment/i);
  });

  test("another website gets no permission to read the answer", async () => {
    const res = await call("/api/scm/suppliers", { headers: { Origin: "https://elsewhere.test" } });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("release checks still pass: health, sign-in status, and the two reads with the service key", async () => {
    const withKey = { headers: { Authorization: `Bearer ${SERVICE_KEY}` } };
    for (const [path, init] of [["/", {}], ["/health", {}], ["/health/db", {}], ["/api/auth/status", {}], ["/api/scm/suppliers", withKey], ["/api/scm/mrp-lead-times", withKey]] as const) {
      expect((await call(path, init)).status, path).toBe(200);
    }
    expect((await call("/api/scm/suppliers", { headers: { Authorization: "Bearer guess" } })).status).toBe(503);
    expect((await call("/api/scm/suppliers", { ...withKey, method: "POST" })).status).toBe(503);
    expect((await call("/api/scm/mfg-sales-orders", withKey)).status).toBe(503);
  });

  test("a browser's permission question passes", async () => {
    expect((await call("/api/scm/suppliers", { method: "OPTIONS" })).status).toBe(200);
  });

  test("a tester enters with the code, in the header or the cookie; a wrong code does not", async () => {
    expect((await call("/api/auth/me", { headers: { "X-Tester-Pass": TESTER } })).status).toBe(200);
    expect((await call("/api/auth/me", { headers: { Cookie: `a=1; hz_tester=${TESTER}` } })).status).toBe(200);
    expect((await call("/api/auth/me", { headers: { "X-Tester-Pass": "guess" } })).status).toBe(503);
  });
});

test("before the server closes, saves are accepted and the status says soon with the time", async () => {
  const startsAt = Date.now() - 1000;
  state = await closing(startsAt);
  expect((await call("/api/scm/suppliers", { method: "POST" })).status).toBe(200);
  const status = await (await call("/api/system-upgrade")).json<Record<string, unknown>>();
  expect(status).toMatchObject({ state: "soon", startsAt: new Date(startsAt).toISOString(), serverClosesAt: new Date(startsAt + 90_000).toISOString() });
});

test("the status address answers when closed, and never carries the tester hash", async () => {
  const res = await call("/api/system-upgrade?detail=1", { headers: { Origin: SCREEN, "X-Tester-Pass": TESTER } });
  const text = await res.text();
  expect(res.status).toBe(200);
  expect(JSON.parse(text)).toMatchObject({ state: "closed", covered: true, tester: true, ready: true, missing: [], held: 0, failed: 0, note: { en: "Made-up note" }, planned: null, cancelled: null, forcedOpen: false, forcedOpenUntil: null });
  expect(text).not.toContain(await sha256(TESTER));
});

test("a server nobody used for a while asks again, so a covered page does not open in the middle", async () => {
  const closed = state;
  state = { changedAt: 1, on: false };
  const first = (await (await call("/api/system-upgrade")).json()) as { state: string };
  state = closed;
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 20_000);
  const second = (await (await call("/api/system-upgrade")).json()) as { state: string };
  expect([first.state, second.state]).toEqual(["open", "closed"]);
});

test("the detail says in words what is missing, and never counts nothing when it could not count", async () => {
  const ask = async (extra: Partial<Env>) => (await call("/api/system-upgrade?detail=1", {}, extra)).json<Record<string, unknown>>();
  expect(await ask({ SYSTEM_UPGRADE_HOLD_KEYS: "1:bm90LWEta2V5" })).toMatchObject({ ready: false, missing: ["The key that protects customer answers is not set (SYSTEM_UPGRADE_HOLD_KEYS)."] });
  expect(await ask({ SYSTEM_UPGRADE_CODE: undefined })).toMatchObject({ ready: false, missing: [expect.stringContaining("SYSTEM_UPGRADE_CODE")] });
  code = `${code}-B`;
  store.state.down = true;
  expect(await ask({})).toMatchObject({ held: null, failed: null });
});

test("a planned closing is in the status while everything still works", async () => {
  const startsAt = Date.now() + 2 * 24 * 60 * MIN;
  state = await closing(startsAt);
  const status = await (await call("/api/system-upgrade")).json<Record<string, unknown>>();
  expect(status).toMatchObject({ state: "open", startsAt: null, planned: { startsAt: new Date(startsAt).toISOString() } });
});

test("no code: everything passes", async () => {
  expect((await call("/api/scm/suppliers", {}, { SYSTEM_UPGRADE_CODE: undefined })).status).toBe(200);
});

describe("customer answers", () => {
  const confirm = { callback_id: "one", event: "confirm", ref: "SO-TEST-1", phone: "60100000000" };
  const amend = { callback_id: "two", event: "amend", ref: "SO-TEST-1", phone: "60100000000" };

  test("kept while closed, unreadable in the file store, and put back in order", async () => {
    expect(await (await call("/api/chat-callback", answerPost(confirm))).json()).toEqual({ ok: true, held: true });
    await new Promise((r) => setTimeout(r, 3));
    await call("/api/chat-callback", answerPost(amend));
    expect(files("held/")).toHaveLength(2);
    expect(JSON.stringify(files("held/"))).not.toMatch(/SO-TEST-1|60100000000|confirm/);
    const seen: unknown[] = [];
    const r = await putBackHeld(env(), code, async () => true, box(async (body) => { seen.push(body); return { finished: true }; }));
    expect(r).toEqual({ finished: 2, waiting: 0, failed: 0 });
    expect(seen).toEqual([confirm, amend]);
    expect(files("held/")).toHaveLength(0);
  });

  test("a wrong key is refused and not kept", async () => {
    expect((await call("/api/chat-callback", answerPost(confirm, "guess"))).status).toBe(503);
    expect(files("held/")).toHaveLength(0);
  });

  test("when it cannot be kept the sender is told so", async () => {
    expect((await call("/api/chat-callback", answerPost(confirm), { SYSTEM_UPGRADE_HOLD_KEYS: "" })).status).toBe(503);
    await call("/health");
    store.state.down = true;
    expect((await call("/api/chat-callback", answerPost(confirm))).status).toBe(503);
  });

  test("after reopening, a new answer waits behind the ones still kept", async () => {
    await call("/api/chat-callback", answerPost(confirm));
    vi.resetModules();
    state = { ...state, on: false, changedAt: Date.now() };
    const fresh = (await import("../src/lib/system-upgrade-gate")).systemUpgradeGate;
    const gate = (init: RequestInit) => fresh(new Request("https://api.test/api/chat-callback", init), env(), (p) => { later.push(p); }, () => undefined);
    expect(await (await gate(answerPost(amend)))?.json()).toEqual({ ok: true, held: true });
    await putBackHeld(env(), code, async () => true, box(async () => ({ finished: true })));
    expect(await gate(answerPost(amend))).toBeNull();
  });

  test("one that fails gets one more try in the next round, and the later answer for that order waits behind it", async () => {
    await call("/api/chat-callback", answerPost(confirm));
    await new Promise((r) => setTimeout(r, 3));
    await call("/api/chat-callback", answerPost(amend));
    await new Promise((r) => setTimeout(r, 3));
    await call("/api/chat-callback", answerPost({ ...confirm, callback_id: "three", ref: "SO-TEST-2" }));
    const order: string[] = [];
    let broken = true;
    const apply = box(async (body) => {
      const id = (body as { callback_id: string }).callback_id;
      order.push(id);
      if (id === "one" && broken) throw new Error("the database went away");
      return { finished: true };
    });
    expect(await putBackHeld(env(), code, async () => true, apply)).toEqual({ finished: 1, waiting: 2, failed: 0 });
    expect(order).toEqual(["one", "three"]);
    expect(files("held/")).toHaveLength(2);
    broken = false;
    expect(await putBackHeld(env(), code, async () => true, apply)).toEqual({ finished: 2, waiting: 0, failed: 0 });
    expect(order).toEqual(["one", "three", "one", "two"]);
  });

  test("after the second try it is on the list for a person, never away, and the later answer goes in", async () => {
    await call("/api/chat-callback", answerPost(confirm));
    await new Promise((r) => setTimeout(r, 3));
    await call("/api/chat-callback", answerPost(amend));
    const apply = box(async (body) => ((body as { callback_id: string }).callback_id === "one" ? { finished: false, why: "Made-up reason.", retry: true } : { finished: true }));
    await putBackHeld(env(), code, async () => true, apply);
    expect(await putBackHeld(env(), code, async () => true, apply)).toEqual({ finished: 1, waiting: 0, failed: 1 });
    expect(files("failed/")).toHaveLength(1);
    expect(files("held/")).toHaveLength(0);
    expect(await heldCounts(env(), code)).toEqual({ held: 0, failed: 1 });
  });

  test("a result that trying again cannot change goes to the person at once", async () => {
    await call("/api/chat-callback", answerPost(confirm));
    expect(await putBackHeld(env(), code, async () => true, box(async () => ({ finished: false, why: "Made-up reason.", retry: false })))).toEqual({ finished: 0, waiting: 0, failed: 1 });
  });

  test("nothing is touched while the system is not ready", async () => {
    await call("/api/chat-callback", answerPost(confirm));
    const putBack = vi.fn();
    await putBackHeld(env(), code, async () => false, box(putBack));
    expect(putBack).not.toHaveBeenCalled();
    expect(files("held/")).toHaveLength(1);
  });

  test("two servers never put the same box back at once", async () => {
    await call("/api/chat-callback", answerPost(confirm));
    let running = 0;
    const putBack = vi.fn(async () => { running += 1; await new Promise((r) => setTimeout(r, 5)); expect(running).toBe(1); return { finished: true as const }; });
    await Promise.all([1, 2].map(() => putBackHeld(env(), code, async () => true, box(putBack))));
    expect(putBack).toHaveBeenCalledTimes(1);
  });
});

test("a refused clock-in leaves one line with the time and a sign-in reference, nothing else", async () => {
  const form = new FormData();
  form.append("action", "CLOCK_IN");
  form.append("lat", "3.1");
  const res = await call("/api/attendance/punch", { method: "POST", headers: { Authorization: "Bearer made-up-token" }, body: form });
  expect(res.status).toBe(503);
  const [[, line]] = files("clock-in/");
  expect(Object.keys(JSON.parse(line.text) as object).sort()).toEqual(["at", "system", "who"]);
  expect(line.text).not.toContain("made-up-token");
});

describe("timers and the queue", () => {
  test("a timer does nothing while closed", async () => {
    const prepare = vi.fn(() => { throw new Error("no database work"); });
    for (const cron of ["* * * * *", "*/5 * * * *", "10 2 * * *", "5 16 * * *"]) {
      await worker.scheduled({ cron, scheduledTime: Date.now(), noRetry: () => {} } as unknown as ScheduledController, env({ DB: { prepare } as unknown as D1Database }), ctx);
    }
    expect(prepare).not.toHaveBeenCalled();
  });

  test("the staging timer looks at the kept answers and does no other work", async () => {
    state = null;
    await holdAnswer(env(), code, JSON.stringify({ event: "confirm", ref: "SO-TEST-1" }));
    const prepare = vi.fn((_sql: string) => { throw new Error("no database in this test"); });
    await worker.scheduled({ cron: "*/2 * * * *", scheduledTime: Date.now(), noRetry: () => {} } as unknown as ScheduledController, env({ DB: { prepare } as unknown as D1Database }), ctx);
    await Promise.all(later);
    expect(prepare.mock.calls).toEqual([["SELECT 1 AS ok"]]);
    expect(files("held/")).toHaveLength(1);
  });

  test("queued work is sent to wait again, so it does not use up its tries", async () => {
    const send = vi.fn(async () => {});
    const msg = { body: { jobId: 5 }, ack: vi.fn(), retry: vi.fn() };
    await worker.queue({ messages: [msg] } as unknown as MessageBatch<never>, env({ SCAN_QUEUE: { send } as unknown as Env["SCAN_QUEUE"] }), ctx);
    expect(send).toHaveBeenCalledWith({ jobId: 5 }, { delaySeconds: 300 });
    expect(msg.ack).toHaveBeenCalled();
    expect(msg.retry).not.toHaveBeenCalled();
  });
});
