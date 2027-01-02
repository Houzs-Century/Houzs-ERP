import { Hono, type Context } from "hono";
import type { Env, Variables } from "../env";
import { supabaseAuth } from "../middleware/auth";
import { forwardedHeaders } from "../../routes/badgeCounts";
import { bandOfDay, bandOrder, mergeBands, type BandNo } from "../../../../shared/src/lib/fleet-day/board-bands";
import { progressMapOf, type JobProgress } from "../../../../shared/src/lib/fleet-day/delivery-job";
import { mytClock } from "../../../../shared/src/lib/fleet-day/delivery-stop-status";
import { addDays } from "../../../../shared/src/lib/fleet-day/fleet-day-cards";
import { fleetDayModel, fleetDaySummaryOf } from "../../../../shared/src/lib/fleet-day/day-model";
import type { PlanningOrder, FleetDayTrip, FleetDayDriver } from "../../../../shared/src/lib/fleet-day/types";
import type { LorryMaster } from "../../../../shared/src/lib/fleet-day/lorry-cards";
import type { FleetDayRoom } from "../../../../shared/src/lib/fleet-day/lorry-room";
import { lorryRoomOf, type RoomLorryRow } from "../lib/lorry-room";
import { readGoods, readOffRoad, RoomReadFailed, seesOnlySomeCompanies, type RoomFacts } from "../lib/lorry-room-reads";

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

/** Runs one internal GET through the whole app, as the caller (their headers, their guards, their company). */
export type FleetDayDispatch = (c: Ctx, req: Request) => Promise<Response>;

/** Board band requests running at once, the same cap the page's request queue uses. */
export const SUMMARY_BOARD_IN_FLIGHT = 2;

/** Days of job progress the page reads (useJobProgressMap). */
export const JOB_PROGRESS_DAYS = 45;

class InnerReadFailed extends Error {
  constructor(readonly source: string, readonly status: number) {
    super(`${source} answered HTTP ${status}`);
  }
}

type BandPage = { orders?: PlanningOrder[]; band?: { page_count: number } };

async function readJson<T>(dispatch: FleetDayDispatch, c: Ctx, source: string, path: string): Promise<T> {
  const req = new Request(`${new URL(c.req.url).origin}/api/scm${path}`, { method: "GET", headers: forwardedHeaders(c.req.raw.headers) });
  const res = await dispatch(c, req);
  if (res.status !== 200) throw new InnerReadFailed(source, res.status);
  return (await res.json()) as T;
}

async function readBand(dispatch: FleetDayDispatch, c: Ctx, band: BandNo): Promise<PlanningOrder[]> {
  const rows: PlanningOrder[] = [];
  for (let page = 0, count = 1; page < count; page += 1) {
    const r = await readJson<BandPage>(dispatch, c, "delivery-planning", `/delivery-planning?band=${band}&page=${page}`);
    rows.push(...(r.orders ?? []));
    count = r.band?.page_count ?? 0;
  }
  return rows;
}

/** The whole Delivery Planning board as the page loads it: all five bands, the day's band first, merged once per row. */
export async function readWholeBoard(dispatch: FleetDayDispatch, c: Ctx, date: string, today: string): Promise<PlanningOrder[]> {
  const order = bandOrder(bandOfDay(date, today));
  const parts: PlanningOrder[][] = new Array(order.length);
  let next = 0;
  const worker = async () => {
    while (next < order.length) {
      const i = next++;
      parts[i] = await readBand(dispatch, c, order[i]!);
    }
  };
  await Promise.all(Array.from({ length: SUMMARY_BOARD_IN_FLIGHT }, worker));
  return mergeBands(parts);
}

async function optional<T>(p: Promise<T>, empty: T, name: string, unavailable: string[]): Promise<T> {
  try {
    return await p;
  } catch {
    unavailable.push(name);
    return empty;
  }
}

function sourceFailed(c: Ctx, e: unknown): Response {
  if (!(e instanceof InnerReadFailed)) throw e;
  const status = e.status === 401 || e.status === 403 ? e.status : 502;
  return c.json({ error: "source_failed", source: e.source, status: e.status, reason: `The ${e.source} read answered HTTP ${e.status}.` }, status);
}

/** The GET /summary handler over any dispatcher and clock (tests pass fakes). */
export function fleetDaySummaryHandler(dispatch: FleetDayDispatch, now: () => Date) {
  return async (c: Ctx) => {
    const at = now();
    const today = mytClock(at).today;
    const date = c.req.query("date") ?? today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.json({ error: "invalid_date", reason: "date=YYYY-MM-DD" }, 400);
    const warehouseId = c.req.query("warehouseId") ?? "";
    const tripQs = new URLSearchParams({ date });
    if (warehouseId) tripQs.set("warehouseId", warehouseId);
    const unavailable: string[] = [];
    try {
      const [board, day, drivers, lorries, progress] = await Promise.all([
        readWholeBoard(dispatch, c, date, today),
        readJson<{ trips?: FleetDayTrip[] }>(dispatch, c, "trips/day", `/trips/day?${tripQs.toString()}`),
        optional(readJson<{ drivers?: FleetDayDriver[] }>(dispatch, c, "drivers", "/drivers").then((r) => r.drivers ?? []), [], "drivers", unavailable),
        optional(readJson<{ lorries?: LorryMaster[] }>(dispatch, c, "lorries", "/lorries").then((r) => r.lorries ?? []), [], "lorries", unavailable),
        optional(
          readJson<{ progress?: JobProgress[] }>(dispatch, c, "delivery-jobs/progress", `/delivery-jobs/progress?since=${addDays(today, -JOB_PROGRESS_DAYS)}`).then((r) => r.progress ?? []),
          [], "delivery-jobs/progress", unavailable,
        ),
      ]);
      const summary = fleetDaySummaryOf({
        date, now: at, board, trips: day.trips ?? [], lorries, drivers, progress: progressMapOf(progress),
      });
      c.header("Cache-Control", "private, no-store");
      return c.json({ ...summary, warehouseId: warehouseId || null, computedAt: at.toISOString(), unavailable });
    } catch (e) {
      return sourceFailed(c, e);
    }
  };
}

/** The GET /room handler: every own lorry's load that day, and a 3PL lorry's on a day it has work. Nothing is written. */
export function fleetDayRoomHandler(dispatch: FleetDayDispatch, now: () => Date, facts: RoomFacts) {
  return async (c: Ctx) => {
    const at = now();
    const today = mytClock(at).today;
    const date = c.req.query("date") ?? today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.json({ error: "invalid_date", reason: "date=YYYY-MM-DD" }, 400);
    try {
      const [board, day, lorries, offRoad] = await Promise.all([
        readWholeBoard(dispatch, c, date, today),
        readJson<{ trips?: FleetDayTrip[] }>(dispatch, c, "trips/day", `/trips/day?date=${date}`),
        readJson<{ lorries?: Array<LorryMaster & RoomLorryRow> }>(dispatch, c, "lorries", "/lorries").then((r) => r.lorries ?? []),
        facts.offRoad(c, date),
      ]);
      const { runs } = fleetDayModel({ date, now: at, board, trips: day.trips ?? [], lorries, drivers: [], progress: new Map() }, () => "");
      const shown = runs.flatMap((run) => {
        const lorry = lorries.find((l) => l.id === run.lorryId);
        return lorry && (run.isInternal || run.docs.length > 0) ? [{ lorry, docs: run.docs }] : [];
      });
      const goods = await facts.goods(c, shown.flatMap((s) => s.docs.filter((d) => d.rowType === "so").map((d) => d.order)));
      const body: FleetDayRoom = {
        date,
        lorries: shown.map((s) => lorryRoomOf(s.lorry, s.docs, goods, offRoad.has(s.lorry.id))),
        someCompaniesHidden: seesOnlySomeCompanies(c),
      };
      c.header("Cache-Control", "private, no-store");
      return c.json(body);
    } catch (e) {
      if (e instanceof RoomReadFailed) return c.json({ error: "load_failed", reason: e.message }, 500);
      return sourceFailed(c, e);
    }
  };
}

/** A router over any dispatcher and clock (tests pass fakes). */
export function fleetDaySummaryRouter(dispatch: FleetDayDispatch, now: () => Date) {
  const router = new Hono<{ Bindings: Env; Variables: Variables }>();
  router.get("/summary", fleetDaySummaryHandler(dispatch, now));
  return router;
}

let appDispatch: FleetDayDispatch | null = null;
/** Wired once in src/index.ts with the app's own fetch. */
export function setFleetDayDispatch(dispatch: FleetDayDispatch): void {
  appDispatch = dispatch;
}

const dispatchThroughApp: FleetDayDispatch = (c, req) => {
  if (!appDispatch) return Promise.reject(new Error("fleet-day dispatch not wired"));
  return appDispatch(c, req);
};

export const fleetDaySummary = new Hono<{ Bindings: Env; Variables: Variables }>();
fleetDaySummary.use("*", supabaseAuth);
fleetDaySummary.get("/summary", fleetDaySummaryHandler(dispatchThroughApp, () => new Date()));
fleetDaySummary.get("/room", fleetDayRoomHandler(dispatchThroughApp, () => new Date(), { goods: readGoods, offRoad: readOffRoad }));
