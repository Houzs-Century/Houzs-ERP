import { describe, expect, test } from "vitest";
import { DEFAULT_PAY_RULES } from "../../scm/shared/hr-pay-rules";
import { minutesFromWorkDate, toAttendanceRules } from "../../scm/shared/hr-attendance";
import { attendanceView, type AttendanceRow } from "./hr-attendance-view";
import { buildTransactions, datesBetween, earlyOutMinutes, type TransactionEmployee } from "./hr-attendance-transactions";

const rules = { ...toAttendanceRules(DEFAULT_PAY_RULES), startMin: 540, endMin: 1050, lateGraceMin: 10 };
const NOW = new Date("2026-12-10T12:00:00+08:00");
const emp = (o: Partial<TransactionEmployee>): TransactionEmployee => ({ id: 7, empNo: "HC0007", name: "Ann", department: "Ops", status: "ACTIVE", joinDate: null, resignedOn: null, ...o });

function run(days: Record<string, { in?: string; out?: string; status?: string; half?: "AM" | "PM" }>, employee = emp({}), from = "2026-12-01", to = "2026-12-01") {
  const at = (d: string, t: string) => new Date(`${d}T${t}:00+08:00`);
  return buildTransactions({
    employees: [employee],
    dates: datesBetween(from, to),
    rulesFor: () => rules,
    holidays: new Map([["2026-12-11", "Sultan of Selangor's Birthday"]]),
    dayOf: (_id, d) => {
      const x = Object.hasOwn(days, d) ? days[d] : null;
      if (!x) return null;
      const row = {
        id: 1, employee_id: 7, work_date: d, status: x.status ?? "PRESENT", half_leave_status: x.half ? "ANNUAL_LEAVE" : null, half_leave_period: x.half ?? null,
        clock_in_at: x.in ? at(d, x.in).toISOString() : null, clock_out_at: x.out ? at(d, x.out).toISOString() : null, in_source: "PHONE", out_source: x.out ? "PHONE" : null,
        in_lat: null, in_lng: null, in_accuracy_m: null, in_geo: null, in_site_id: null, in_distance_m: null, in_photo_key: null,
        out_lat: null, out_lng: null, out_accuracy_m: null, out_geo: null, out_site_id: null, out_distance_m: null, out_photo_key: null, notes: null, segments: null,
      } satisfies AttendanceRow;
      return { view: attendanceView(row, rules, new Map(), NOW, false), outMin: x.out ? minutesFromWorkDate(d, at(d, x.out)) : null };
    },
  });
}

describe("buildTransactions", () => {
  test("shows the shift, the late minutes and the early-out minutes of a day", () => {
    const [r] = run({ "2026-12-01": { in: "09:48", out: "17:00" } });
    expect(r).toMatchObject({ shiftStart: "09:00", shiftEnd: "17:30", earlyOutMin: 30 });
    expect(r.day?.lateMin).toBe(48);
  });

  test("inside the grace is not late, and leaving after the shift end is not early", () => {
    const [r] = run({ "2026-12-01": { in: "09:10", out: "17:45" } });
    expect(r.day?.lateMin).toBe(0);
    expect(r.earlyOutMin).toBe(0);
  });

  test("a missing clock-out, a half day and half-day leave are never early out", () => {
    expect(run({ "2026-12-01": { in: "09:00" } })[0]).toMatchObject({ earlyOutMin: 0, day: { forgotOut: true } });
    expect(run({ "2026-12-01": { in: "09:00", out: "13:00", status: "HALF_DAY" } })[0].earlyOutMin).toBe(0);
    expect(run({ "2026-12-01": { in: "09:00", out: "13:00", half: "PM" } })[0].earlyOutMin).toBe(0);
  });

  test("lists days with no record, and marks Sundays and holidays", () => {
    const rows = run({}, emp({}), "2026-12-05", "2026-12-11");
    expect(rows).toHaveLength(7);
    expect(rows.every((r) => r.day === null)).toBe(true);
    expect(rows.filter((r) => r.restDay).map((r) => r.workDate)).toEqual(["2026-12-06"]);
    expect(rows.at(-1)?.holiday).toBe("Sultan of Selangor's Birthday");
  });

  test("no empty lines before joining or after resigning, but a recorded day always shows", () => {
    expect(run({}, emp({ joinDate: "2026-12-03" }), "2026-12-01", "2026-12-04").map((r) => r.workDate)).toEqual(["2026-12-03", "2026-12-04"]);
    const left = emp({ status: "RESIGNED", resignedOn: "2026-12-02" });
    expect(run({ "2026-12-04": { in: "09:00", out: "17:30" } }, left, "2026-12-01", "2026-12-04").map((r) => r.workDate)).toEqual(["2026-12-01", "2026-12-02", "2026-12-04"]);
  });

  test("a rest day worked has no early out", () => {
    const view = run({ "2026-12-06": { in: "11:00", out: "14:00" } }, emp({}), "2026-12-06", "2026-12-06")[0].day;
    expect(earlyOutMinutes(view, 14 * 60, rules)).toBe(210);
    expect(earlyOutMinutes(view, 14 * 60, { ...rules, lateCounts: false })).toBe(0);
  });
});
