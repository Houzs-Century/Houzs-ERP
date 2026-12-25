import { describe, expect, it } from "vitest";
import { matchesShow, minutesLabel, parseShow, summarise, transactionStatus } from "./attendanceTransactionRules";
import type { AttendanceDay, AttendanceTransaction } from "./hrApi";

const side = { at: "", clock: "09:00", source: "PHONE" as const, geo: null, siteName: null, distanceM: null, lat: null, lng: null, accuracyM: null, hasPhoto: false };
const day = (o: Partial<AttendanceDay>): AttendanceDay => ({
  id: 1, employeeId: 1, workDate: "2026-12-01", status: "PRESENT", halfLeave: null, in: side, out: side, open: false, forgotOut: false,
  shiftEndMin: 1050, segments: [], lateMin: 0, regularMin: 450, otMin: 0, shortfallMin: 0, spanMin: 510, notes: null, ...o,
});
const row = (o: Partial<AttendanceTransaction>): AttendanceTransaction => ({
  employeeId: 1, empNo: "HC0001", name: "Ann", department: null, workDate: "2026-12-01", shiftStart: "09:00", shiftEnd: "17:30",
  restDay: false, holiday: null, earlyOutMin: 0, day: day({}), ...o,
});

describe("transactionStatus", () => {
  it.each([
    [row({}), "Present"],
    [row({ day: day({ lateMin: 48 }) }), "Late"],
    [row({ earlyOutMin: 30 }), "Early out"],
    [row({ day: day({ lateMin: 48, forgotOut: true }) }), "No clock-out"],
    [row({ day: day({ status: "ANNUAL_LEAVE", in: null }) }), "Annual Leave"],
    [row({ day: null }), "No record"],
    [row({ day: null, restDay: true }), "Sunday"],
    [row({ day: null, restDay: true, holiday: "Christmas" }), "Holiday"],
  ])("row %# reads %s", (r, label) => expect(transactionStatus(r).label).toBe(label));
});

describe("late and exception filters", () => {
  const rows = [
    row({ day: day({ lateMin: 48 }) }),
    row({ workDate: "2026-12-02", day: day({ lateMin: 20, forgotOut: true }) }),
    row({ employeeId: 2, earlyOutMin: 30 }),
    row({ employeeId: 2, day: null }),
    row({ employeeId: 2, day: null, restDay: true }),
  ];
  it("totals days, minutes and people", () =>
    expect(summarise(rows)).toEqual({ punched: 3, lateDays: 2, lateMin: 68, latePeople: 1, earlyDays: 1, earlyMin: 30, noOut: 1, noRecord: 1 }));
  it("keeps a late day with no clock-out under both filters", () => {
    expect(rows.filter((r) => matchesShow(r, "late"))).toHaveLength(2);
    expect(rows.filter((r) => matchesShow(r, "noout"))).toHaveLength(1);
    expect(rows.filter((r) => matchesShow(r, "norecord"))).toHaveLength(1);
  });
  it("reads an unknown filter as all, and formats minutes", () => {
    expect(parseShow("x")).toBe("all");
    expect([minutesLabel(48), minutesLabel(183)]).toEqual(["48m", "3h 03m"]);
  });
});
