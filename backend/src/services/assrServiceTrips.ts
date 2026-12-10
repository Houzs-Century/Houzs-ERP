import type { Env } from "../types";
import { getSupabaseService, isSupabaseConfigured } from "../db/supabase";
import { echoAssrCrew } from "../scm/lib/trip-crew-echo";
import { formatLegKey } from "../scm/lib/assr-extra-legs";

export type AssrServiceTripStatus = "completed" | "cancelled" | "scheduled" | "pending";

/** One arranged customer-facing trip of a service case (inspection / pickup /
 *  delivery, trip 1 from the case columns and trips 2..N from assr_case_legs)
 *  with the crew of the fleet trip it rides. Detail route only. */
export interface AssrServiceTrip {
  leg_type: "customer_pickup" | "inspection" | "delivery";
  seq: number;
  requested_date: string | null;
  sched_date: string | null;
  actual_date: string | null;
  cancelled_at: string | null;
  time_range: string | null;
  status: AssrServiceTripStatus;
  trip_no: string | null;
  trip_date: string | null;
  driver: string | null;
  helpers: string[];
  lorry: string | null;
}

type CaseRow = Record<string, unknown>;
type LegType = AssrServiceTrip["leg_type"];

const BASE_LEG_COLUMNS: Record<LegType, { requested: string; sched: string; actual: string; cancelled: string; timeRange: string }> = {
  inspection: { requested: "inspection_visit_at", sched: "sched_inspection_date", actual: "actual_inspection_at", cancelled: "inspection_cancelled_at", timeRange: "inspection_time_range" },
  customer_pickup: { requested: "customer_pickup_at", sched: "sched_pickup_date", actual: "actual_pickup_at", cancelled: "pickup_cancelled_at", timeRange: "pickup_time_range" },
  delivery: { requested: "do_date", sched: "sched_delivery_date", actual: "actual_delivery_at", cancelled: "delivery_cancelled_at", timeRange: "delivery_time_range" },
};

const LEG_TYPES = Object.keys(BASE_LEG_COLUMNS) as LegType[];

const dayOf = (v: unknown): string | null => {
  const s = v == null ? "" : String(v).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
};

const textOf = (v: unknown): string | null => {
  const s = v == null ? "" : String(v).trim();
  return s || null;
};

export function serviceTripStatus(t: Pick<AssrServiceTrip, "actual_date" | "cancelled_at" | "sched_date" | "trip_no">): AssrServiceTripStatus {
  if (t.actual_date) return "completed";
  if (t.cancelled_at) return "cancelled";
  if (t.sched_date || t.trip_no) return "scheduled";
  return "pending";
}

function blankTrip(legType: LegType, seq: number, dates: { requested: unknown; sched: unknown; actual: unknown; cancelled: unknown; timeRange: unknown }): AssrServiceTrip {
  return {
    leg_type: legType,
    seq,
    requested_date: dayOf(dates.requested),
    sched_date: dayOf(dates.sched),
    actual_date: dayOf(dates.actual),
    cancelled_at: dayOf(dates.cancelled),
    time_range: textOf(dates.timeRange),
    status: "pending",
    trip_no: null,
    trip_date: null,
    driver: null,
    helpers: [],
    lorry: null,
  };
}

export function baseServiceTrips(caseRow: CaseRow): AssrServiceTrip[] {
  return LEG_TYPES.map((legType) => {
    const col = BASE_LEG_COLUMNS[legType];
    return blankTrip(legType, 1, {
      requested: caseRow[col.requested], sched: caseRow[col.sched], actual: caseRow[col.actual],
      cancelled: caseRow[col.cancelled], timeRange: caseRow[col.timeRange],
    });
  });
}

const isLegType = (v: unknown): v is LegType => LEG_TYPES.includes(v as LegType);

export function extraServiceTrips(legRows: CaseRow[]): Array<{ legId: number; trip: AssrServiceTrip }> {
  return legRows.filter((l) => isLegType(l.leg_type)).map((l) => ({
    legId: Number(l.id),
    trip: blankTrip(l.leg_type as LegType, Number(l.seq), {
      requested: l.requested_date, sched: l.sched_date, actual: l.actual_date, cancelled: l.cancelled_at, timeRange: l.time_range,
    }),
  }));
}

const tripDay = (t: AssrServiceTrip): string => t.actual_date ?? t.trip_date ?? t.sched_date ?? t.requested_date ?? "9999-99-99";

const hasAnything = (t: AssrServiceTrip): boolean =>
  !!(t.requested_date || t.sched_date || t.actual_date || t.trip_no || t.driver || t.lorry || t.helpers.length);

export async function attachServiceTrips(env: Env, caseRow: CaseRow): Promise<void> {
  const caseId = Number(caseRow.id);
  const base = baseServiceTrips(caseRow).map((trip) => ({ legId: null as number | null, trip }));
  let extra: Array<{ legId: number | null; trip: AssrServiceTrip }> = [];
  try {
    const q = await env.DB.prepare(
      `SELECT id, leg_type, seq, requested_date, sched_date, actual_date, cancelled_at, time_range
         FROM assr_case_legs WHERE assr_id = ? AND archived_at IS NULL ORDER BY leg_type, seq`,
    ).bind(caseId).all();
    extra = extraServiceTrips(q.results as CaseRow[]);
  } catch (e) {
    console.warn("[assr-detail] extra service trips skipped:", e);
  }
  const all = [...base, ...extra];

  if (isSupabaseConfigured(env)) {
    const legIdByKey = new Map<string, number | null>();
    const crewRows = all.map(({ legId, trip }) => {
      const key = formatLegKey(trip.leg_type, trip.seq);
      legIdByKey.set(key, legId);
      return { assr_id: caseId, so_doc_no: key, job_kind: trip.leg_type, crew: null, trip_no: null, trip_date: null, trip };
    });
    try {
      await echoAssrCrew(getSupabaseService(env), crewRows, legIdByKey);
      for (const r of crewRows as Array<{ trip: AssrServiceTrip; trip_no: string | null; trip_date: string | null; crew: { driver_1_name: string | null; helper_1_name: string | null; helper_2_name: string | null; lorry_plate: string | null } | null }>) {
        r.trip.trip_no = r.trip_no;
        r.trip.trip_date = r.trip_date;
        r.trip.driver = r.crew?.driver_1_name ?? null;
        r.trip.helpers = [r.crew?.helper_1_name, r.crew?.helper_2_name].filter((h): h is string => !!h);
        r.trip.lorry = r.crew?.lorry_plate ?? null;
      }
    } catch (e) {
      console.warn("[assr-detail] service trip crew lookup skipped:", e);
    }
  }

  caseRow.service_trips = all
    .map(({ trip }) => ({ ...trip, status: serviceTripStatus(trip) }))
    .filter(hasAnything)
    .sort((a, b) => tripDay(a).localeCompare(tripDay(b)) || a.leg_type.localeCompare(b.leg_type) || a.seq - b.seq);
}
