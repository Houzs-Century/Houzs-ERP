import { describe, expect, test } from "vitest";
import { tripCrewKey } from "./hr-trip-crew-day";

describe("tripCrewKey", () => {
  test("a day and an employee make one key, so 1 on the 21st is not 12 on the 1st", () => {
    expect(tripCrewKey("2026-12-17", 12)).toBe("2026-12-17|12");
    expect(tripCrewKey("2026-12-1", 21)).not.toBe(tripCrewKey("2026-12-12", 1));
  });
});
