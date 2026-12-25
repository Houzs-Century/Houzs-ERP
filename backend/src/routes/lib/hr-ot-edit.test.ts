import { describe, expect, test } from "vitest";
import { hrOtNote, overlappingOt, parseHrOt } from "./hr-ot-edit";

const claim = (work_date: string, start_min: number, end_min: number, status = "CONFIRMED") => ({ work_date, start_min, end_min, status });

describe("parseHrOt", () => {
  test("an overnight window rolls past midnight", () => {
    expect(parseHrOt({ startHHMM: "19:30", endHHMM: "04:00", reason: " SPCC setup " })).toEqual({ startMin: 1170, endMin: 1680, reason: "SPCC setup" });
  });
  test("a reason is required, and the times must read", () => {
    expect(parseHrOt({ startHHMM: "19:00", endHHMM: "20:00", reason: " " })).toHaveProperty("problem");
    expect(parseHrOt({ startHHMM: "19:00", reason: "x" })).toHaveProperty("problem");
  });
});

describe("hrOtNote", () => {
  test("keeps the claim's own note and only HR's latest change", () => {
    const once = hrOtNote("Auto from punch", { startMin: 1080, endMin: 1349 }, "Per OT form");
    expect(once).toBe("Auto from punch | HR: was 18:00-22:29. Per OT form");
    expect(hrOtNote(once, { startMin: 1140, endMin: 1320 }, "Typo")).toBe("Auto from punch | HR: was 19:00-22:00. Typo");
  });
});

describe("overlappingOt", () => {
  const w = { startMin: 1140, endMin: 1320 };
  test("a window that touches another's end is not an overlap", () => {
    expect(overlappingOt("2026-12-04", w, [claim("2026-12-04", 300, 360), claim("2026-12-04", 1320, 1380)])).toBeUndefined();
  });
  test("same day, and either side of midnight", () => {
    expect(overlappingOt("2026-12-04", w, [claim("2026-12-04", 1300, 1400)])).toBeTruthy();
    expect(overlappingOt("2026-12-05", { startMin: 60, endMin: 120 }, [claim("2026-12-04", 1170, 1680)])).toBeTruthy();
    expect(overlappingOt("2026-12-04", { startMin: 1170, endMin: 1680 }, [claim("2026-12-05", 60, 120)])).toBeTruthy();
    expect(overlappingOt("2026-12-31", { startMin: 1170, endMin: 1680 }, [claim("2027-01-01", 60, 120)])).toBeTruthy();
  });
  test("a rejected claim is out of the way", () => {
    expect(overlappingOt("2026-12-04", w, [claim("2026-12-04", 1140, 1320, "REJECTED")])).toBeUndefined();
  });
});
