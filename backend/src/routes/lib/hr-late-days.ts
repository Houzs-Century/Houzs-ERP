import { computeAttendanceDay, workClock, type AttendanceRules } from "../../scm/shared/hr-attendance";
import { variablePayWindow } from "../../scm/shared/hr-payroll";

export type LateAdjustment = { lateMin: number; reason: string; byName: string | null };
export type LateDay = { workDate: string; shiftStart: string; clockIn: string; punchLateMin: number; lateMin: number; adjustment: LateAdjustment | null };

/** One punched day as a late day, or null when the punch itself is not late. */
export function lateDayOf(workDate: string, inMin: number, rules: AttendanceRules, adjustment: LateAdjustment | null): LateDay | null {
  const punchLateMin = computeAttendanceDay(inMin, inMin, { ...rules, lateCapMin: undefined }).lateMin;
  if (punchLateMin <= 0) return null;
  const { lateMin } = computeAttendanceDay(inMin, inMin, { ...rules, lateCapMin: adjustment?.lateMin });
  return { workDate, shiftStart: workClock(rules.startMin), clockIn: workClock(inMin), punchLateMin, lateMin, adjustment };
}

const nextPeriod = (p: string): string => {
  const [y, m] = p.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};

/** The payroll months whose pay cycle takes in this date: its own month, or the next one after the cutoff. */
export function periodsPaying(workDate: string, cutoffDayOf: (period: string) => number, resignedOn: string): string[] {
  const own = workDate.slice(0, 7);
  return [own, nextPeriod(own)].filter((p) => {
    const [y, m] = p.split("-").map(Number);
    const w = variablePayWindow(y, m, cutoffDayOf(p), resignedOn);
    return workDate >= w.from && workDate <= w.to;
  });
}

/** The one payroll month a date is listed under: the first that pays it, else its own when a cut-off change leaves it in none. */
export const payMonthOf = (workDate: string, cutoffDayOf: (period: string) => number, resignedOn: string): string =>
  periodsPaying(workDate, cutoffDayOf, resignedOn).at(0) ?? workDate.slice(0, 7);

/** The new lateness and reason, "undo" to go back to the punch, or a sentence saying what is wrong. */
export function parseLateAdjustment(body: Record<string, unknown>, punchLateMin: number): { lateMin: number; reason: string } | "undo" | { problem: string } {
  if (body.lateMin === null) return "undo";
  const lateMin = body.lateMin;
  if (typeof lateMin !== "number" || !Number.isInteger(lateMin) || lateMin < 0) return { problem: "Late minutes must be a whole number, 0 to cancel the lateness." };
  if (lateMin >= punchLateMin) return { problem: `The punch is ${punchLateMin} min late. Enter fewer minutes, or 0 to cancel.` };
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  if (!reason) return { problem: "Give a reason for the change." };
  return { lateMin, reason };
}
