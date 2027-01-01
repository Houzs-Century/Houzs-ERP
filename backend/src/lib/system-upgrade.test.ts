import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fakeBucket } from "../../tests/helpers/fakeBucket";
import type { Env } from "../types";
import { forcedOpenUntil, noticeOf, timersPaused, upgradeCode, upgradeStatus } from "./system-upgrade";

const T0 = Date.parse("2030-03-01T14:00:00.000Z");
const MIN = 60_000;
let n = 0;
let code = "";
let store = fakeBucket();
let hub: { systems: Record<string, unknown> } | "down" | "silent" = { systems: {} };
let asked = 0;
const later: Promise<unknown>[] = [];
const keep = (work: Promise<unknown>) => { later.push(work); };
const settle = async () => { await Promise.all(later.splice(0)); };

const env = (extra: Partial<Env> = {}) => ({ POD_BUCKET: store.bucket, SYSTEM_UPGRADE_CODE: code, ...extra }) as Env;
const on = (startsAt: number, changedAt: number, extra: Record<string, unknown> = {}) => ({
  changedAt, on: true, windowId: "w", startsAt: new Date(startsAt).toISOString(), serverClosesAt: new Date(startsAt + 90_000).toISOString(),
  expectedEndAt: null, endedAt: null, note: { en: "", zh: "" }, testerHash: null, ...extra,
});
const off = (changedAt: number) => ({ ...on(T0, changedAt), on: false, endedAt: new Date(changedAt).toISOString() });
const says = (state: unknown) => { hub = { systems: { [code]: state } }; };
const phase = async (openGoodForMs: number | null = null) => (await upgradeStatus(env(), code, keep, openGoodForMs)).phase;
const anotherServer = async () => {
  vi.resetModules();
  const fresh = await import("./system-upgrade");
  return async () => (await fresh.upgradeStatus(env(), code, keep, null)).phase;
};

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  n += 1;
  code = `T${n}-TEST`.padStart(7, "A");
  store = fakeBucket();
  asked = 0;
  hub = { systems: {} };
  vi.stubGlobal("fetch", (_url: string, init: { signal: AbortSignal }) => {
    asked += 1;
    if (hub === "down") return Promise.reject(new Error("no route"));
    if (hub === "silent") return new Promise((_, reject) => { init.signal.addEventListener("abort", () => { reject(new Error("timeout")); }); });
    return Promise.resolve(Response.json({ v: 1, now: new Date().toISOString(), ...hub }));
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  later.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("what a server believes", () => {
  test("no code: off, and it says so in the log", () => {
    expect(upgradeCode({} as Env)).toBeNull();
    expect(upgradeCode({ SYSTEM_UPGRADE_CODE: "hc; drop" } as Env)).toBeNull();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("the maintenance gate is off"));
  });

  test("a system the hub has never closed is open, and nothing is written", async () => {
    expect(await phase()).toBe("open");
    await settle();
    expect(store.state.writes).toBe(0);
  });

  test("soon until 90 seconds after the start, then closed", async () => {
    says(on(T0 + 5 * MIN, T0));
    expect(await phase()).toBe("soon");
    vi.setSystemTime(T0 + 5 * MIN + 89_000);
    expect(await phase()).toBe("soon");
    vi.setSystemTime(T0 + 5 * MIN + 90_000);
    expect(await phase()).toBe("closed");
  });

  test("a closing planned for another day changes nothing until 15 minutes before it", async () => {
    const startsAt = T0 + 3 * 24 * 60 * MIN;
    says(on(startsAt, T0));
    expect(await phase()).toBe("open");
    await settle();
    const { writes } = store.state;
    hub = "silent";
    vi.setSystemTime(T0 + 60 * MIN);
    expect(await phase()).toBe("open");
    await vi.advanceTimersByTimeAsync(1_500);
    await settle();
    says(on(startsAt, T0));
    vi.setSystemTime(startsAt - 15 * MIN - 1);
    expect(await phase()).toBe("open");
    await settle();
    expect(store.state.writes).toBe(writes);
    vi.setSystemTime(startsAt - 15 * MIN + 20_000);
    expect(await phase()).toBe("soon");
    vi.setSystemTime(startsAt + 90_000);
    expect(await phase()).toBe("closed");
  });

  test("a server that slept through a planned start asks the hub before it lets anything in", async () => {
    says(on(T0 + 60 * MIN, T0));
    expect(await phase()).toBe("open");
    await settle();
    vi.setSystemTime(T0 + 70 * MIN);
    expect(await phase()).toBe("closed");
  });

  test("a serverClosesAt inside the 90 seconds is not believed", async () => {
    says(on(T0, T0, { serverClosesAt: new Date(T0).toISOString() }));
    expect(await phase()).toBe("soon");
  });

  test("known open: the answer does not wait for the hub, and the news is used next time", async () => {
    says(off(T0 - MIN));
    await phase();
    await settle();
    vi.setSystemTime(T0 + 20_000);
    says(on(T0 - 10 * MIN, T0));
    expect(await phase()).toBe("open");
    await settle();
    expect(await phase()).toBe("closed");
  });

  test("a save asks the hub first once the last open is 90 seconds old", async () => {
    says(off(T0 - MIN));
    await phase();
    await settle();
    says(on(T0 - 10 * MIN, T0));
    vi.setSystemTime(T0 + 89_000);
    expect(await phase(90_000)).toBe("open");
    later.length = 0;
    vi.setSystemTime(T0 + 180_000);
    says(off(T0 + 2 * MIN));
    await phase(0);
    says(on(T0 - 10 * MIN, T0 + 3 * MIN));
    vi.setSystemTime(T0 + 270_000);
    expect(await phase(90_000)).toBe("closed");
  });

  test("a save waits at most 1.5 seconds for a silent hub, and only one save in 15 seconds waits", async () => {
    says(off(T0 - MIN));
    await phase();
    await settle();
    hub = "silent";
    vi.setSystemTime(T0 + 100_000);
    const first = phase(90_000);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await first).toBe("open");
    expect(Date.now() - T0).toBeLessThanOrEqual(101_500);
    const before = asked;
    expect(await phase(90_000)).toBe("open");
    expect(asked).toBe(before);
  });

  test("a server that just started and cannot reach the hub waits for the saved copy before it lets a second request in", async () => {
    says(on(T0 - 10 * MIN, T0));
    await phase();
    hub = "down";
    const { bucket } = store;
    const read = bucket.get.bind(bucket);
    vi.spyOn(bucket, 'get').mockImplementation((key) => vi.advanceTimersByTimeAsync(500).then(() => read(key)));
    const other = await anotherServer();
    const first = other();
    await vi.advanceTimersByTimeAsync(100);
    const second = other();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await Promise.all([first, second])).toEqual(["closed", "closed"]);
  });

  test("a timer never acts on an old open", async () => {
    says(off(T0 - MIN));
    await phase();
    await settle();
    vi.setSystemTime(T0 + 20_000);
    says(on(T0 - 10 * MIN, T0));
    expect(await timersPaused(env(), keep)).toBe(true);
  });

  test("timers stop from the announced start, before the server refuses", async () => {
    says(on(T0 + MIN, T0));
    expect(await timersPaused(env(), keep)).toBe(false);
    vi.setSystemTime(T0 + MIN);
    expect(await timersPaused(env(), keep)).toBe(true);
    expect(await phase()).toBe("soon");
  });

  test("one shared question for many requests, and none within 15 seconds", async () => {
    await Promise.all([phase(), phase(), phase()]);
    expect(asked).toBe(1);
    vi.setSystemTime(T0 + 14_000);
    await phase();
    expect(asked).toBe(1);
  });

  test("a silent hub costs a new server at most 1.5 seconds", async () => {
    hub = "silent";
    const answer = phase();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await answer).toBe("open");
    expect(Date.now() - T0).toBeLessThanOrEqual(1_500);
  });

  test("the newest live answer wins even with a smaller number", async () => {
    says(on(T0 - 10 * MIN, 900));
    expect(await phase()).toBe("closed");
    vi.setSystemTime(T0 + 16_000);
    says(off(5));
    expect(await phase()).toBe("open");
  });

  test("an answer that is not understood changes nothing", async () => {
    says(on(T0 - 10 * MIN, 900));
    await phase();
    vi.setSystemTime(T0 + 16_000);
    says({ changedAt: 901, on: true, startsAt: "soonish" });
    expect(await phase()).toBe("closed");
  });
});

describe("when the hub cannot be reached", () => {
  test("closed stays closed, also on a server that just started", async () => {
    says(on(T0 - 10 * MIN, T0));
    expect(await phase()).toBe("closed");
    hub = "down";
    vi.setSystemTime(T0 + 60 * MIN);
    expect(await phase()).toBe("closed");
    expect(await (await anotherServer())()).toBe("closed");
  });

  test("a server that still believes open learns of the closing from the saved copy", async () => {
    says(off(T0 - MIN));
    const other = await anotherServer();
    expect(await other()).toBe("open");
    await settle();
    vi.setSystemTime(T0 + 5_000);
    says(on(T0 - 10 * MIN, T0));
    expect(await phase()).toBe("closed");
    hub = "down";
    vi.setSystemTime(T0 + 25_000);
    await other();
    await settle();
    expect(await other()).toBe("closed");
  });

  test("the closing is in the file store before anyone is told it is closed", async () => {
    says(on(T0 - 10 * MIN, T0));
    await phase();
    expect([...store.files.keys()]).toEqual([`system-upgrade/${code}/state.json`]);
  });

  test("neither readable: open, and logged", async () => {
    hub = "down";
    store.state.down = true;
    expect(await phase()).toBe("open");
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("could not be read"), "file store down");
  });

  test("a late write of an older closing does not replace the reopening", async () => {
    says(on(T0 - 10 * MIN, T0));
    await phase();
    vi.setSystemTime(T0 + 16_000);
    says(off(T0 + 16_000));
    await phase();
    await settle();
    const slow = await anotherServer();
    says(on(T0 - 10 * MIN, T0));
    await slow();
    await settle();
    hub = "down";
    expect(await (await anotherServer())()).toBe("open");
  });

  test("a plan the hub confirmed shortly before the closing still closes", async () => {
    says(on(T0 + 5 * MIN, T0));
    await phase();
    vi.setSystemTime(T0 + 3 * MIN);
    await phase();
    hub = "down";
    vi.setSystemTime(T0 + 7 * MIN);
    expect(await phase()).toBe("closed");
    expect(await (await anotherServer())()).toBe("closed");
  });

  test("a plan last confirmed more than five minutes before the closing does not close by itself", async () => {
    says(on(T0 + 30 * MIN, T0));
    await phase();
    hub = "down";
    vi.setSystemTime(T0 + 32 * MIN);
    expect(await phase()).toBe("open");
    expect(await (await anotherServer())()).toBe("open");
  });
});

describe("the notice for signed-in staff", () => {
  const read = async () => noticeOf((await upgradeStatus(env(), code, keep, 0)).window, Date.now());
  const startsAt = T0 + 3 * 24 * 60 * MIN;

  test("a planned closing is told days ahead, and no longer once the 15 minutes begin", async () => {
    says(on(startsAt, T0, { expectedEndAt: new Date(startsAt + 180 * MIN).toISOString() }));
    expect(await read()).toEqual({ planned: { startsAt: new Date(startsAt).toISOString(), expectedEndAt: new Date(startsAt + 180 * MIN).toISOString() }, cancelled: null });
    vi.setSystemTime(startsAt - 14 * MIN);
    expect(await read()).toEqual({ planned: null, cancelled: null });
  });

  test("a cancelled one is told until the old start", async () => {
    const cancelled = { startsAt: new Date(startsAt).toISOString(), expectedEndAt: null };
    says({ ...off(T0), cancelled });
    expect(await read()).toEqual({ planned: null, cancelled });
    vi.setSystemTime(startsAt);
    expect(await read()).toEqual({ planned: null, cancelled: null });
  });
});

describe("the local override", () => {
  const until = (at: number) => ({ SYSTEM_UPGRADE_FORCE_OPEN_UNTIL: new Date(at).toISOString() }) as Env;
  test("wins over the hub, without asking it", async () => {
    says(on(T0 - 10 * MIN, T0));
    expect(await upgradeStatus(env(until(T0 + 60 * MIN)), code, keep, null)).toEqual({ phase: "open", window: null, forcedOpenUntil: new Date(T0 + 60 * MIN).toISOString() });
    expect(asked).toBe(0);
  });
  test("past, unreadable or more than 24 hours ahead: ignored", () => {
    expect(forcedOpenUntil(until(T0 - 1), T0)).toBeNull();
    expect(forcedOpenUntil({ SYSTEM_UPGRADE_FORCE_OPEN_UNTIL: "tomorrow" } as Env, T0)).toBeNull();
    expect(forcedOpenUntil(until(T0 + 25 * 60 * MIN), T0)).toBeNull();
  });
});
