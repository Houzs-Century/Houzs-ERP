import { describe, expect, it } from "vitest";

import { clockPairs, dayByEmployee, outStateOf, punchOf, punchPlace } from "./attendanceToday";
import type { AttendanceDay, AttendanceResponse } from "./hrApi";

function day(status: AttendanceDay["status"], lateMin: number, clock: string | null): AttendanceDay {
  return {
    id: 1,
    employeeId: 1,
    workDate: "2026-11-20",
    status,
    halfLeave: null,
    in: clock ? ({ clock } as AttendanceDay["in"]) : null,
    out: null,
    open: false,
    forgotOut: false,
    shiftEndMin: 1080,
    segments: [],
    lateMin,
    regularMin: 0,
    otMin: 0,
    shortfallMin: 0,
    spanMin: null,
    notes: null,
  };
}

describe("punchPlace", () => {
  const side = (over: Partial<NonNullable<AttendanceDay["in"]>>) => ({ at: "", clock: "08:00", source: "PHONE", geo: "IN", siteName: "KL Warehouse", distanceM: 20, lat: 3, lng: 101, accuracyM: 10, hasPhoto: true, ...over }) as NonNullable<AttendanceDay["in"]>;
  it("inside a site is at that site", () => {
    expect(punchPlace(side({}))).toEqual({ tone: "ok", label: "At KL Warehouse" });
  });
  it("outside every site, or with no GPS, is outstation", () => {
    expect(punchPlace(side({ geo: "OUT", distanceM: 1200 }))).toEqual({ tone: "warn", label: "Outstation, 1.2 km from KL Warehouse" });
    expect(punchPlace(side({ geo: "NONE", siteName: null, distanceM: null }))).toEqual({ tone: "warn", label: "Outstation, no GPS" });
  });
  it("a time HR keyed has no place", () => {
    expect(punchPlace(side({ source: "MANUAL", geo: null })).label).toBe("Keyed by HR");
  });
});

describe("clockPairs", () => {
  it("lists every stored pair, and falls back to the day's one in/out", () => {
    const one = day("PRESENT", 0, "08:00");
    expect(clockPairs(one)).toEqual([{ in: one.in, out: null }]);
    const a = { in: { clock: "08:00" }, out: { clock: "12:00" } } as AttendanceDay["segments"][number];
    const b = { in: { clock: "13:00" }, out: null } as AttendanceDay["segments"][number];
    expect(clockPairs({ ...one, segments: [a, b] })).toEqual([a, b]);
    expect(clockPairs(null)).toEqual([]);
  });
});

describe("outStateOf", () => {
  it("a forgotten punch reads no clock-out, not on shift", () => {
    expect(outStateOf({ ...day("PRESENT", 0, "08:00"), forgotOut: true })).toBe("no-clock-out");
    expect(outStateOf(day("PRESENT", 0, "08:00"))).toBe("on-shift");
    expect(outStateOf(null)).toBe("none");
  });
});

describe("punchOf", () => {
  it("no record reads as not in", () => {
    expect(punchOf(null).state).toBe("out");
  });
  it("present on time is on duty, carrying the clock-in time", () => {
    const r = punchOf(day("PRESENT", 0, "07:58"));
    expect(r.state).toBe("on");
    expect(r.time).toBe("07:58");
  });
  it("present past the shift start is late", () => {
    const r = punchOf(day("PRESENT", 18, "08:18"));
    expect(r.state).toBe("late");
    expect(r.lateMin).toBe(18);
  });
  it("half day counts as present", () => {
    expect(punchOf(day("HALF_DAY", 0, "08:00")).state).toBe("on");
  });
  it("the four approved-leave statuses are leave", () => {
    for (const s of ["ANNUAL_LEAVE", "MEDICAL_LEAVE", "REST_DAY", "UNPAID_LEAVE"] as const) {
      expect(punchOf(day(s, 0, null)).state).toBe("leave");
    }
  });
  it("marked absent reads as not in", () => {
    expect(punchOf(day("ABSENT", 0, null)).state).toBe("out");
  });
});

describe("dayByEmployee", () => {
  it("is empty for no response", () => {
    expect(dayByEmployee(null).size).toBe(0);
  });
  it("maps each row's day by employee id, keeping a null day", () => {
    const res = {
      rows: [
        { employee: { id: 7 }, day: day("PRESENT", 0, "08:00") },
        { employee: { id: 9 }, day: null },
      ],
    } as unknown as AttendanceResponse;
    const m = dayByEmployee(res);
    expect(m.get(7)?.status).toBe("PRESENT");
    expect(m.get(9)).toBeNull();
    expect(m.has(3)).toBe(false);
  });
});
