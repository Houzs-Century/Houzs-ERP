import { APPROVED_LEAVE_STATUSES } from "../../vendor/shared/hr-attendance";
import { distanceLabel } from "../../vendor/shared/hr-attendance";
import type { AttendanceDay, AttendanceResponse, PunchSide } from "./hrApi";

export type PunchState = "on" | "late" | "out" | "leave";

const LEAVE_STATUSES = new Set<string>(APPROVED_LEAVE_STATUSES);

export function punchOf(day: AttendanceDay | null): { state: PunchState; time: string | null; lateMin: number } {
  if (!day) return { state: "out", time: null, lateMin: 0 };
  if (LEAVE_STATUSES.has(day.status)) return { state: "leave", time: null, lateMin: 0 };
  if (day.status === "PRESENT" || day.status === "HALF_DAY") return { state: day.lateMin > 0 ? "late" : "on", time: day.in?.clock ?? null, lateMin: day.lateMin };
  return { state: "out", time: null, lateMin: 0 };
}

export type PlaceTone = "ok" | "warn" | "muted";

/** Where a punch was made, for the day list: inside a site, or outstation (outside every site, or no GPS). */
export function punchPlace(side: PunchSide): { tone: PlaceTone; label: string } {
  if (side.source === "MANUAL") return { tone: "muted", label: "Keyed by HR" };
  if (side.source === "AUTO") return { tone: "muted", label: "Filled by system" };
  if (side.geo === "IN") return { tone: "ok", label: `At ${side.siteName ?? "site"}` };
  if (side.geo === "OUT" && side.distanceM != null) return { tone: "warn", label: `Outstation, ${distanceLabel(side.distanceM)} from ${side.siteName ?? "site"}` };
  return { tone: "warn", label: "Outstation, no GPS" };
}

export type OutState = "none" | "on-shift" | "no-clock-out" | "done";

export function outStateOf(day: AttendanceDay | null): OutState {
  if (!day?.in) return "none";
  if (day.forgotOut) return "no-clock-out";
  return day.out ? "done" : "on-shift";
}

export type ClockPair = { in: PunchSide; out: PunchSide | null };

/** Every clock pair of the day, oldest first; a day without stored pairs is its one in/out. */
export function clockPairs(day: AttendanceDay | null): ClockPair[] {
  if (!day?.in) return [];
  return day.segments.length > 0 ? day.segments : [{ in: day.in, out: day.out }];
}

export function dayByEmployee(res: AttendanceResponse | null): Map<number, AttendanceDay | null> {
  const m = new Map<number, AttendanceDay | null>();
  for (const row of res?.rows ?? []) m.set(row.employee.id, row.day);
  return m;
}
