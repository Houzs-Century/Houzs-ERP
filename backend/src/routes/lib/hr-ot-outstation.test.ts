import { describe, expect, test } from "vitest";
import { DEFAULT_TRIP_RATES } from "../../scm/shared/hr-trip-pay";
import { outstationCrew } from "./hr-ot-outstation";

describe("outstationCrew", () => {
  test("everyone on a row to a paid outstation state is outstation that day", () => {
    const crew = outstationCrew([{ state: "Johor", crew: [13, 12, 15] }], DEFAULT_TRIP_RATES);
    expect([...crew].sort()).toEqual([12, 13, 15]);
  });
  test("a state spelled the other way still counts", () => {
    expect(outstationCrew([{ state: "Penang", crew: [9] }], DEFAULT_TRIP_RATES).has(9)).toBe(true);
  });
  test("home-area and Singapore rows, and a blank state, are not outstation", () => {
    const rows = [
      { state: "Selangor", crew: [1, 2] },
      { state: "Singapore", crew: [3] },
      { state: null, crew: [4] },
    ];
    expect(outstationCrew(rows, DEFAULT_TRIP_RATES).size).toBe(0);
  });
  test("one outstation row among home rows marks only its own crew", () => {
    const rows = [
      { state: "Kuala Lumpur", crew: [1, 2] },
      { state: "Johor", crew: [3, 2] },
    ];
    expect([...outstationCrew(rows, DEFAULT_TRIP_RATES)].sort()).toEqual([2, 3]);
  });
});
