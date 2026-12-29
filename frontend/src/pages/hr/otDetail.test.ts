import { describe, expect, it } from "vitest";
import { otDayHours, otDayKind, otMultiplierRows, type OtDayDetail } from "./otDetail";

const weekday: OtDayDetail = { date: "2026-12-01", hours: 4.5, kind: "WEEKDAY", paySen: 6264, bands: [{ hours: 4.5, multiplier: 1.5, paySen: 6264 }] };
const sunday: OtDayDetail = { date: "2026-12-13", hours: 6, kind: "SUNDAY", paySen: 6496, bands: [{ hours: 4, multiplier: 1, paySen: 3712 }, { hours: 2, multiplier: 1.5, paySen: 2784 }] };
const old: OtDayDetail = { date: "2026-11-01", hours: 2, kind: "HOLIDAY" };

describe("overtime on a payslip", () => {
  it("adds the hours at each multiplier across the month", () => {
    expect(otMultiplierRows([weekday, sunday])).toEqual([
      { label: "x1.0, 4 h", paySen: 3712 },
      { label: "x1.5, 6.5 h", paySen: 9048 },
    ]);
  });
  it("shows a day's hours at each multiplier", () => {
    expect(otDayHours(sunday)).toBe("4 h x1.0 + 2 h x1.5");
    expect([weekday, sunday, old].map(otDayKind)).toEqual(["", "Sunday", "Public holiday"]);
  });
  it("a slip stored before the breakdown keeps its plain hours and claims no multiplier", () => {
    expect(otMultiplierRows([weekday, old])).toBeNull();
    expect(otDayHours(old)).toBe("2 h");
  });
});
