import { describe, expect, it } from "vitest";
import { gpsQuiet } from "./systemHealthServices";
import { workingDay } from "../services/workingDay";

const at = (iso: string) => Date.parse(iso);
const quiet = (newest: string | null, now: string, holiday = false) =>
  gpsQuiet(newest === null ? null : new Date(at(newest)).toISOString(), workingDay(at(now), holiday), at(now));

describe("no lorry position for 4 working hours", () => {
  it("is flagged on a working day, and still at night after a silent afternoon", () => {
    expect(quiet("2026-12-29T08:55:00+08:00", "2026-12-29T13:00:00+08:00")).toBe(true);
    expect(quiet("2026-12-29T13:00:00+08:00", "2026-12-29T23:00:00+08:00")).toBe(true);
    expect(quiet(null, "2026-12-29T13:00:00+08:00")).toBe(true);
  });

  it("is not flagged while positions come, before 13:00, at the weekend or on a holiday", () => {
    expect(quiet("2026-12-29T10:00:00+08:00", "2026-12-29T13:00:00+08:00")).toBe(false);
    expect(quiet("2026-12-28T17:00:00+08:00", "2026-12-29T12:59:00+08:00")).toBe(false);
    expect(quiet("2026-12-25T10:00:00+08:00", "2026-12-27T15:00:00+08:00")).toBe(false);
    expect(quiet("2026-12-28T10:00:00+08:00", "2026-12-29T15:00:00+08:00", true)).toBe(false);
  });
});
