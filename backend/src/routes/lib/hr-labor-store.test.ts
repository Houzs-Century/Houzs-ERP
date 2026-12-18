import { describe, expect, it } from "vitest";
import { afterHalfDayLeave } from "./hr-labor-store";

describe("afterHalfDayLeave", () => {
  it("covers half the standard day for a paid half-day leave", () => {
    expect(afterHalfDayLeave(4, "ANNUAL_LEAVE", 480)).toBe(0);
    expect(afterHalfDayLeave(5.5, "EMERGENCY_LEAVE", 480)).toBe(1.5);
    expect(afterHalfDayLeave(1, "ANNUAL_LEAVE", 480)).toBe(0);
  });

  it("leaves the dock alone for an unpaid half day or no leave", () => {
    expect(afterHalfDayLeave(4, "UNPAID_LEAVE", 480)).toBe(4);
    expect(afterHalfDayLeave(4, null, 480)).toBe(4);
  });
});
