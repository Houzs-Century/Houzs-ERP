import { workClock, type AttendanceRules } from "../../scm/shared/hr-attendance";
import { employedOn } from "../../scm/shared/hr-employee";
import type { AttendanceView } from "./hr-attendance-view";

export type TransactionEmployee = {
  id: number;
  empNo: string;
  name: string;
  department: string | null;
  status: string;
  joinDate: string | null;
  resignedOn: string | null;
};

export type AttendanceTransaction = {
  employeeId: number;
  empNo: string;
  name: string;
  department: string | null;
  workDate: string;
  shiftStart: string;
  shiftEnd: string;
  restDay: boolean;
  holiday: string | null;
  earlyOutMin: number;
  day: AttendanceView | null;
};

export const MAX_TRANSACTION_DAYS = 62;

export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Minutes left before the shift end. Only a real clock-out counts, and a day HR marked half (or half-day leave) or a rest day worked has no fixed end to leave before. */
export function earlyOutMinutes(day: AttendanceView | null, outMin: number | null, rules: AttendanceRules): number {
  if (!day || outMin == null || day.open || day.forgotOut) return 0;
  if (!rules.lateCounts || day.status === "HALF_DAY" || day.halfLeave) return 0;
  return Math.max(0, rules.endMin - outMin);
}

/** One line per employee per date, including dates with no record, so a missing day is visible. */
export function buildTransactions(args: {
  employees: ReadonlyArray<TransactionEmployee>;
  dates: ReadonlyArray<string>;
  dayOf: (employeeId: number, workDate: string) => { view: AttendanceView; outMin: number | null } | null;
  rulesFor: (workDate: string, employeeId: number) => AttendanceRules;
  holidays: ReadonlyMap<string, string>;
}): AttendanceTransaction[] {
  const rows: AttendanceTransaction[] = [];
  for (const e of args.employees) {
    for (const workDate of args.dates) {
      const found = args.dayOf(e.id, workDate);
      const employed = employedOn(e.status, e.resignedOn, workDate) && (!e.joinDate || workDate >= e.joinDate);
      if (!found && !employed) continue;
      const rules = args.rulesFor(workDate, e.id);
      rows.push({
        employeeId: e.id,
        empNo: e.empNo,
        name: e.name,
        department: e.department,
        workDate,
        shiftStart: workClock(rules.startMin),
        shiftEnd: workClock(rules.endMin),
        restDay: new Date(`${workDate}T00:00:00Z`).getUTCDay() === 0,
        holiday: args.holidays.get(workDate) ?? null,
        earlyOutMin: earlyOutMinutes(found?.view ?? null, found?.outMin ?? null, rules),
        day: found?.view ?? null,
      });
    }
  }
  return rows;
}
