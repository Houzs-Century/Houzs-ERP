import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeBucket } from "./helpers/fakeBucket";
import type { Env } from "../src/types";
import worker, { app } from "../src/index";
import { keepMissedTimer, takeMissedTimer } from "../src/lib/system-upgrade-timers";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NIGHT = "5 16 * * *";
const BATCH = "0 2 * * *";
const INVOICES = "10 2 * * *";
// 00:05 on 1 Jan 2027 in Malaysia: the run that closes the month and the year.
const YEAR_TURN = Date.parse("2026-12-31T16:05:00.000Z");

let n = 0;
let code = "";
let store = fakeBucket();
let state: Record<string, unknown> = {};
let prepare = vi.fn();
const later: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => { later.push(p); }, passThroughOnException: () => {} } as unknown as ExecutionContext;
const env = () => ({ POD_BUCKET: store.bucket, SYSTEM_UPGRADE_CODE: code, DB: { prepare } as unknown as D1Database }) as Env;
const ring = (cron: string, scheduledTime: number) => worker.scheduled({ cron, scheduledTime, noRetry: () => {} } as unknown as ScheduledController, env(), ctx);
const waiting = () => [...store.files.keys()].filter((k) => k.includes(`/${code}/missed-timers/`));
const closedSince = (startsAt: number) => ({
  changedAt: startsAt, on: true, windowId: "w", startsAt: new Date(startsAt).toISOString(), serverClosesAt: new Date(startsAt + 90_000).toISOString(), expectedEndAt: null, note: { en: "" }, testerHash: null,
});
const open = (at: number) => { vi.setSystemTime(at); state = { changedAt: at, on: false }; };

beforeEach(() => {
  n += 1;
  code = `T${n}-TEST`.padStart(7, "A");
  store = fakeBucket();
  prepare = vi.fn(() => { throw new Error("no database in this test"); });
  vi.useFakeTimers({ toFake: ["Date"], now: YEAR_TURN });
  state = closedSince(YEAR_TURN - 10 * MIN);
  vi.stubGlobal("fetch", async () => Response.json({ v: 1, systems: { [code]: state } }));
  vi.spyOn(app, "fetch").mockResolvedValue(new Response(""));
  for (const level of ["error", "log", "warn"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(async () => {
  await Promise.allSettled(later);
  later.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("the 00:05 run missed while closed runs once after the opening, with its own time", async () => {
  await ring(NIGHT, YEAR_TURN);
  expect(prepare).not.toHaveBeenCalled();
  open(YEAR_TURN + 62 * MIN);
  const scheduled = vi.spyOn(worker, "scheduled");
  await ring("* * * * *", YEAR_TURN + 62 * MIN);
  await ring("* * * * *", YEAR_TURN + 72 * MIN);
  expect(scheduled.mock.calls.map(([event]) => [event.cron, event.scheduledTime])).toEqual([
    ["* * * * *", YEAR_TURN + 62 * MIN], [NIGHT, YEAR_TURN], ["* * * * *", YEAR_TURN + 72 * MIN],
  ]);
  expect(waiting()).toEqual([]);
});

test("nothing runs while the system is still closed", async () => {
  await ring(NIGHT, YEAR_TURN);
  vi.setSystemTime(YEAR_TURN + 62 * MIN);
  await ring("* * * * *", YEAR_TURN + 62 * MIN);
  expect(prepare).not.toHaveBeenCalled();
  expect(waiting()).toHaveLength(1);
});

test("only the daily timers are written down; the others do their work on the next run", async () => {
  for (const cron of ["* * * * *", "*/5 * * * *", "*/15 * * * *", "3,33 * * * *"]) await ring(cron, YEAR_TURN);
  expect(waiting()).toEqual([]);
  for (const cron of [NIGHT, BATCH, INVOICES]) await ring(cron, YEAR_TURN);
  expect(waiting()).toHaveLength(3);
});

test("two missed timers run ten minutes apart, the older one first", async () => {
  const ten = YEAR_TURN + 9 * HOUR + 55 * MIN;
  await keepMissedTimer(env(), INVOICES, ten + 10 * MIN);
  await keepMissedTimer(env(), BATCH, ten);
  const at = ten + 57 * MIN;
  open(at);
  expect(await takeMissedTimer(env(), at)).toEqual({ cron: BATCH, scheduledTime: ten });
  for (let i = 1; i < 10; i++) expect(await takeMissedTimer(env(), at + i * MIN)).toBeNull();
  expect(await takeMissedTimer(env(), at + 10 * MIN)).toEqual({ cron: INVOICES, scheduledTime: ten + 10 * MIN });
});

test("one that is too late is dropped, so it never runs on the wrong day or writes to people at night", async () => {
  const at = YEAR_TURN + 24 * HOUR + 2 * MIN;
  open(at);
  await keepMissedTimer(env(), NIGHT, YEAR_TURN);
  await keepMissedTimer(env(), BATCH, YEAR_TURN + 9 * HOUR + 55 * MIN);
  expect(await takeMissedTimer(env(), at)).toBeNull();
  expect(waiting()).toEqual([]);
});

test("without a maintenance in the last day the file store is not asked", async () => {
  const at = YEAR_TURN + 62 * MIN;
  open(at);
  state = { changedAt: at - 30 * HOUR, on: false };
  await keepMissedTimer(env(), NIGHT, YEAR_TURN);
  const list = vi.spyOn(store.bucket, "list");
  expect(await takeMissedTimer(env(), at)).toBeNull();
  expect(list).not.toHaveBeenCalled();
});
