import { isFairJob } from "../../scm/shared/hr-trip-pay";
import { jobTypeOfRow, rowHrEdited, type SourceRow } from "./hr-trip-store";
import type { hr_trip_rows } from "../../db/schema";

type RowRecord = typeof hr_trip_rows.$inferSelect;

const VALUE_FIELDS = [
  "trip_date",
  "doc_no",
  "transfer_to",
  "ref_no",
  "job_type",
  "event_type",
  "local_total_sen",
  "state",
  "postcode",
  "lorry_plate",
  "driver_1_name",
  "driver_2_name",
  "helper_1_name",
  "helper_2_name",
] as const;
const SEATS = ["driver_1", "driver_2", "helper_1", "helper_2"] as const;
type ValueField = (typeof VALUE_FIELDS)[number];
type LinkField = `${(typeof SEATS)[number]}_employee_id` | "trip_ref" | "venue_key";

/** One thing a stop says differently: the field, its old value and its new one. */
export type TripChange = { field: ValueField | LinkField; from: string | number | null; to: string | number | null };
export type TripChangeKind = "APPLIED" | "HELD" | "GONE" | "BACK";

/** The columns two versions of a stop are compared on. */
export type Comparable = Record<ValueField | LinkField, unknown> & { kind: unknown };

const text = (v: unknown) => String(v ?? "").trim();
const cell = (v: unknown): string | number | null => (typeof v === "number" ? v : text(v) || null);
const jobOf = (r: Comparable) => jobTypeOfRow({ job_type: r.job_type as string | null, kind: text(r.kind), doc_no: text(r.doc_no), ref_no: text(r.ref_no) });

/** The employee a name on a trip belongs to, or null (`nameIndex`). */
export type FindEmployee = (name: string) => number | null;

/** What `to` says differently from `from`, as HR would read it. A person link is
 *  listed only when the name on the seat is the same; `ignoreUnlinked` skips a
 *  link one side does not have (a name typed or pasted may have none). Two spellings that
 *  `employeeOf` finds the same employee for are no change (owner 2026-12-26). The lorry run and
 *  the venue matter to Setup / Dismantle only. Pure. */
export function planningDiff(from: Comparable, to: Comparable, ignoreUnlinked = false, employeeOf: FindEmployee = () => null): TripChange[] {
  const out: TripChange[] = [];
  const idOn = (r: Comparable, s: (typeof SEATS)[number]) => (r[`${s}_employee_id`] as number | null) ?? employeeOf(text(r[`${s}_name`]));
  const respelled = new Set<string>(SEATS.filter((s) => idOn(from, s) != null && idOn(from, s) === idOn(to, s)).map((s) => `${s}_name`));
  const put = (field: TripChange["field"], a: unknown, b: unknown) => {
    if (text(a) !== text(b)) out.push({ field, from: cell(a), to: cell(b) });
  };
  for (const f of VALUE_FIELDS) {
    if (respelled.has(f)) continue;
    if (f === "job_type") put(f, jobOf(from), jobOf(to));
    else if (f === "local_total_sen") put(f, Number(from[f] ?? 0), Number(to[f] ?? 0));
    else put(f, from[f], to[f]);
  }
  for (const s of SEATS) {
    if (text(from[`${s}_name`]) !== text(to[`${s}_name`])) continue;
    const [a, b] = [from[`${s}_employee_id`], to[`${s}_employee_id`]];
    if (ignoreUnlinked && (a == null || b == null)) continue;
    put(`${s}_employee_id`, a, b);
  }
  if (isFairJob(jobOf(to))) {
    put("trip_ref", from.trip_ref, to.trip_ref);
    put("venue_key", from.venue_key, to.venue_key);
  }
  return out;
}

/** Which record a row was read from: a delivery order, a project's setup / dismantle
 *  crew, or a Delivery Planning job. Null for a pasted or hand-added row. */
export type TripOrigin = "DO" | "PROJECT" | "JOB";
export function originOf(r: Pick<RowRecord, "source" | "source_ref">): TripOrigin | null {
  if (r.source !== "PLANNING") return null;
  if (r.source_ref?.startsWith("do:")) return "DO";
  return r.source_ref?.startsWith("project:") ? "PROJECT" : "JOB";
}

export type PlanningStatus = "NONE" | "UNREAD" | "SAME" | "KEPT" | "DIFFERS" | "GONE";

/** How a row stands against Delivery Planning, and what Planning says differently
 *  (from = the row, to = Planning). DIFFERS waits for HR; KEPT is HR's own version. */
export function planningStateOf(r: RowRecord, employeeOf?: FindEmployee): { status: PlanningStatus; differs: TripChange[] } {
  if (r.source !== "PLANNING") return { status: "NONE", differs: [] };
  if (r.source_missing_at != null) return { status: "GONE", differs: [] };
  if (r.source_row == null) return { status: "UNREAD", differs: [] };
  const differs = planningDiff(r, r.source_row as SourceRow, true, employeeOf);
  if (!differs.length) return { status: "SAME", differs };
  return { status: r.source_kept_at != null && rowHrEdited(r) ? "KEPT" : "DIFFERS", differs };
}

/** Changes whenever the row or what Planning says of it does, so a tick or a choice
 *  made on a stale screen is refused. */
export const rowRev = (r: Pick<RowRecord, "updated_at" | "source_row_at" | "source_missing_at">): string =>
  [r.updated_at, r.source_row_at, r.source_missing_at].map((t) => (t ? String(Date.parse(t)) : "")).join("-");
