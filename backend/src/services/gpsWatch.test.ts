import { afterEach, describe, expect, it, vi } from "vitest";
import type { DB } from "../db/client";
import { readServices } from "../routes/systemHealthServices";
import { pollItrack } from "../scm/lib/itrack-poll";
import { pollVelocity } from "../scm/lib/velocity-poll";
import type { Env } from "../types";
import { alertGps, gpsNotices } from "./gpsAlerts";
import { nextTrackers, silentLorries, watchGps, type Tracker, type Trackers } from "./gpsWatch";
import { servicesCheck } from "./healthHub";
import { servicesSection } from "./healthDetails";
import { workingDay } from "./workingDay";

const { posted } = vi.hoisted(() => ({ posted: [] as Array<{ title: string; userIds: unknown[] }> }));
vi.mock("./personalNotice", () => ({ postPersonalNotice: async (_env: unknown, n: { title: string; userIds: unknown[] }) => { posted.push(n); } }));
vi.mock("./permissionHolders", async (orig) => ({ ...(await orig<object>()), usersOnDeskFor: async () => ({ userIds: [1] }) }));

const MIN = 60_000;
const START = Date.parse("2027-01-05T14:00:00+08:00");
const SETTINGS = { ITRACK_ACCOUNT: "zztest", ITRACK_PASSWORD: "zztest", VELOCITY_REFRESH_TOKEN: "zztest", VELOCITY_CUSTOMER_ID: "1" };

function setup(own: Array<{ plate: string; drives_without: boolean }> = [], holidays: string[] = []) {
  const kept = new Map<string, string>();
  const writes: string[] = [];
  const env = {
    ...SETTINGS,
    SESSION_CACHE: {
      get: async (key: string, type?: string) => {
        const value = kept.get(key) ?? null;
        return value !== null && type === "json" ? JSON.parse(value) as unknown : value;
      },
      put: async (key: string, value: string) => { writes.push(key); kept.set(key, value); },
      delete: async (key: string) => { kept.delete(key); },
    },
    DB: { prepare: () => ({ all: async () => ({ results: [] }), bind: () => ({ run: async () => ({}) }) }) },
  } as unknown as Env;
  let newest = START;
  const db = {
    get: async (query: unknown) => ({ lists: 1, off: holidays.some((d) => JSON.stringify(query).includes(d)) ? 1 : 0, last_success_at: null, last_failure_at: null, last_error: null, attempts_24h: 0, failures_24h: 0 }),
    execute: async (query: unknown) => {
      const text = JSON.stringify(query);
      if (text.includes("drives_without")) return own;
      return text.includes("ORDER BY recorded_at DESC") ? [{ recorded_at: new Date(newest).toISOString() }] : [];
    },
  } as unknown as DB;
  const at = async (nowMs: number) => {
    newest = nowMs - 2 * MIN;
    const rows = await readServices(db, env, nowMs);
    return { rows, itrack: rows.find((r) => r.key === "gps_itrack")!, velocity: rows.find((r) => r.key === "gps_velocity")! };
  };
  return { env, db, writes, at };
}

const answer = (reply: (path: string) => Response) => vi.stubGlobal("fetch", vi.fn(async (url: string) => reply(new URL(url).pathname)));
const json = (body: object) => Response.json({ code: 0, ...body });
const good = (path: string) =>
  path === "/api/authorization" ? json({ record: { access_token: "zztest" } }) : json({ record: [] });

async function everyMinute(env: Env, from: number, minutes: number) {
  for (let m = 0; m < minutes; m++) await watchGps(env, "itrack", from + m * MIN, () => pollItrack(env)).catch(() => undefined);
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("a GPS provider whose calls keep failing", () => {
  it("is quiet after one failed call, yellow within 20 minutes with the reason, red after an hour, and ok at once when it answers", async () => {
    const { env, at } = setup();
    answer(() => new Response("", { status: 502 }));
    await everyMinute(env, START, 1);
    expect((await at(START + MIN)).itrack).toMatchObject({ status: "ok", note: null });
    await everyMinute(env, START + MIN, 9);
    expect((await at(START + 10 * MIN)).itrack.status).toBe("ok");
    await everyMinute(env, START + 10 * MIN, 10);
    const yellow = (await at(START + 20 * MIN));
    expect(yellow.itrack).toMatchObject({ status: "warning", note: expect.stringMatching(/^No positions could be read for 1\d minutes: the provider's server has a fault \(502\)$/), last_error: "itrack /api/authorization -> HTTP 502" });
    expect(yellow.velocity.status).toBe("ok");
    expect(servicesCheck(yellow.rows)).toMatchObject({ status: "warning", summary: expect.stringContaining("Lorry GPS (iTrack): No positions could be read") });
    await everyMinute(env, START + 20 * MIN, 46);
    const red = await at(START + 66 * MIN);
    expect(red.itrack.status).toBe("critical");
    expect(servicesCheck(red.rows).status).toBe("critical");
    answer(good);
    await everyMinute(env, START + 66 * MIN, 1);
    expect((await at(START + 67 * MIN)).itrack).toMatchObject({ status: "ok", last_failure_at: null });
  });

  it("says a refused sign-in after the second refusal, for both providers", async () => {
    const { env, at } = setup();
    answer(() => Response.json({ code: 20001 }));
    await everyMinute(env, START, 1);
    expect((await at(START + MIN)).itrack.status).toBe("ok");
    await everyMinute(env, START + MIN, 1);
    expect((await at(START + 2 * MIN)).itrack).toMatchObject({ status: "warning", note: "Sign-in refused, renew the password. No positions come in" });

    answer(() => new Response("", { status: 401 }));
    for (const m of [0, 5]) await expect(watchGps(env, "velocity", START + m * MIN, () => pollVelocity(env))).rejects.toThrow("-> 401");
    expect((await at(START + 6 * MIN)).velocity).toMatchObject({ status: "warning", note: "Sign-in refused, renew the key. No positions come in" });
  });

  it("does not add up failures on both sides of a pause, and failures with good calls between them", async () => {
    const { env, at } = setup();
    answer(() => new Response("", { status: 502 }));
    await everyMinute(env, START, 1);
    await everyMinute(env, START + 60 * MIN, 1);
    expect((await at(START + 61 * MIN)).itrack.status).toBe("ok");
    for (let m = 62; m < 92; m++) {
      answer(m % 2 ? good : () => new Response("", { status: 502 }));
      await everyMinute(env, START + m * MIN, 1);
    }
    expect((await at(START + 92 * MIN)).itrack.status).toBe("ok");
  });

  it("writes nothing while all is well, and at most once in 4 minutes while it fails", async () => {
    const { env, writes } = setup();
    answer(good);
    await everyMinute(env, START, 60);
    expect(writes.filter((k) => k.startsWith("gps:"))).toEqual([]);
    answer(() => new Response("", { status: 502 }));
    await everyMinute(env, START + 60 * MIN, 60);
    expect(writes.filter((k) => k.startsWith("gps:")).length).toBeLessThanOrEqual(15);
  });

  it("never stops the positions when the key store is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const down = { SESSION_CACHE: { get: async () => { throw new Error("down"); } } } as unknown as Env;
    expect(await watchGps(down, "itrack", START, async (): Promise<{ skipped?: true; stored: number }> => ({ stored: 1 }))).toEqual({ stored: 1 });
  });
});

describe("one lorry that goes silent", () => {
  const day = workingDay(START, false);
  const own = (drives_without = false) => [{ plate: "ZZ 1", drives_without }];
  const kept = (state: Tracker["state"], sinceMs: number): Trackers => ({ ZZ1: { state, since: new Date(sinceMs).toISOString() } });

  it("warns only on a proven signal: a parked lorry is fine", () => {
    expect(silentLorries(kept("ok", START - 90 * 86_400_000), own(), day, START)).toEqual([]);
    expect(silentLorries(kept("ok", START), own(true), day, START)).toEqual([{ plate: "ZZ 1", why: "it is driving, but this tracker stands still" }]);
    expect(silentLorries(kept("missing", START - 59 * MIN), own(), day, START)).toEqual([]);
    expect(silentLorries(kept("missing", START - 60 * MIN), own(), day, START)).toHaveLength(1);
    expect(silentLorries(kept("ended", START - 60 * MIN), own(), day, START)).toHaveLength(1);
    expect(silentLorries(kept("offline", START - 3 * 60 * MIN), own(), day, START)).toEqual([]);
    expect(silentLorries(kept("offline", START - 20 * 60 * MIN), own(), day, START)).toHaveLength(1);
  });

  it("counts offline hours from the morning, so a lorry parked since Friday is not reported when Monday opens", () => {
    const friday = Date.parse("2027-01-08T19:00:00+08:00");
    const monday = (time: string) => Date.parse(`2027-01-11T${time}:00+08:00`);
    const on = (nowMs: number) => silentLorries(kept("offline", friday), own(), workingDay(nowMs, false), nowMs);
    expect(on(monday("12:59"))).toEqual([]);
    expect(on(monday("13:00"))).toHaveLength(1);
  });

  it("notices a tracker Velocity stops listing, and says nothing on a weekend or a public holiday", async () => {
    const { env, at } = setup([{ plate: "ZZ 1", drives_without: false }], ["2027-01-06"]);
    // A sign-in with years left: a poll that keeps it between runs must still note the trackers on the later runs.
    const token = `h.${btoa(JSON.stringify({ exp: 4_000_000_000 }))}.s`;
    const poll = (devices: object[]) => {
      answer((path) => (path.includes("oauth2") ? Response.json({ token }) : Response.json({ devices })));
      return watchGps(env, "velocity", Date.now(), () => pollVelocity(env));
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START);
    await poll([{ vehicle_registration: "ZZ 1" }]);
    vi.setSystemTime(START + 5 * MIN);
    await poll([]);
    const on = async (day: string) => (await at(Date.parse(`${day}T16:00:00+08:00`))).velocity;
    expect(await on("2027-01-05")).toMatchObject({ status: "warning", lorries: ["ZZ 1"] });
    for (const off of ["2027-01-06", "2027-01-09", "2027-01-10"]) expect((await on(off)).status).toBe("ok");
    expect((await on("2027-01-11")).status).toBe("warning");
  });

  it("never warns for a lorry that had no tracker here, or that is not an own lorry in use", () => {
    expect(silentLorries({}, own(true), day, START)).toEqual([]);
    expect(silentLorries(kept("missing", START - 5 * 60 * MIN), [], day, START)).toEqual([]);
  });

  it("keeps a tracker that disappears, forgets it after 14 days, and says nothing changed when nothing did", () => {
    const first = nextTrackers(null, [{ plate: "ZZ1", state: "ended" }, { plate: "ZZ1", state: "ok" }], START)!;
    expect(first).toEqual(kept("ok", START));
    expect(nextTrackers(first, [{ plate: "ZZ1", state: "ok" }], START + MIN)).toBeNull();
    const gone = nextTrackers(first, [], START + MIN)!;
    expect(gone).toEqual(kept("missing", START + MIN));
    expect(nextTrackers(gone, [], START + 15 * 86_400_000)).toEqual({});
  });

  it("names the lorry in the details and the bell, never in the report card, and is silent at night", async () => {
    const { env, at } = setup([{ plate: "ZZ 1", drives_without: false }, { plate: "ZZ 2", drives_without: false }]);
    const list = (status: number) => (path: string) =>
      path === "/api/authorization" ? json({ record: { access_token: "zztest" } })
      : path === "/api/device/list" ? json({ record: [{ imei: "1", platenumber: "ZZ 1" }, { imei: "2", platenumber: "ZZ 2" }] })
      : json({ record: [{ imei: "1", datastatus: status }, { imei: "2", datastatus: 2 }] });
    vi.useFakeTimers({ toFake: ["Date"] });
    const runAt = async (nowMs: number, status: number) => { vi.setSystemTime(nowMs); answer(list(status)); await everyMinute(env, nowMs, 1); };
    await runAt(START, 2);
    await runAt(START + MIN, 3);
    const { rows, itrack, velocity } = await at(START + 62 * MIN);
    expect(velocity.status).toBe("ok");
    expect(itrack).toMatchObject({ status: "warning", lorries: ["ZZ 1"], note: "1 lorry sends no position: the provider has stopped its tracker (expired or blocked)" });
    expect(JSON.stringify(servicesCheck(rows))).not.toContain("ZZ 1");
    expect(servicesSection(rows, null, new Date(START).toISOString()).rows.find((r) => r.name === "Lorry GPS (iTrack)")?.note).toContain("Lorry: ZZ 1");
    expect(gpsNotices(rows)).toMatchObject([{ key: "gps_itrack", title: "Lorry GPS (iTrack): no position from ZZ 1" }]);
    expect((await at(START + 9 * 60 * MIN)).itrack.status).toBe("ok");
  });
});

describe("the bell for a GPS connection", () => {
  const row = (over: object) => ({ key: "gps_itrack", name: "Lorry GPS (iTrack)", status: "warning" as const, ok: true, note: "Sign-in refused", last_success_at: null, last_failure_at: "2027-01-05T06:00:00Z", last_error: "itrack -> code 20001", attempts_24h: null, failures_24h: null, ...over });

  it("rings for iTrack with the reason, and leaves a failing Velocity to its own job", () => {
    expect(gpsNotices([row({})])).toMatchObject([{ title: "Lorry GPS (iTrack) needs a look", body: expect.stringContaining("Sign-in refused. Last error: itrack -> code 20001.") }]);
    expect(gpsNotices([row({ key: "gps_velocity" }), row({ status: "ok" })])).toEqual([]);
    expect(gpsNotices([row({ key: "gps_velocity", last_failure_at: null })])).toHaveLength(1);
  });

  it("tells the desk about the same matter at most once in 24 hours", async () => {
    const { env, db } = setup();
    answer(() => Response.json({ code: 20001 }));
    await everyMinute(env, START, 2);
    let toldAt: string | null = null;
    const desk = { ...env, DB: { prepare: () => ({ bind: () => ({ first: async () => (toldAt ? { created_at: toldAt } : null) }) }) } } as unknown as Env;
    const now = START + 2 * MIN;
    expect(await alertGps(desk, db, now)).toContain("gps_itrack");
    expect(posted.find((n) => n.title === "Lorry GPS (iTrack) needs a look")).toMatchObject({ userIds: [1], source: "gps_alert" });
    toldAt = new Date(now - 23 * 60 * MIN).toISOString();
    expect(await alertGps(desk, db, now)).toEqual([]);
    toldAt = new Date(now - 24 * 60 * MIN).toISOString();
    expect(await alertGps(desk, db, now)).toContain("gps_itrack");
  });
});
