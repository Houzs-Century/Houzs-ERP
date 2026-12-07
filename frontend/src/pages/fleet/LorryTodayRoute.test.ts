import { describe, expect, it } from "vitest";
import { mapLegend } from "./LorryTodayRoute";

describe("mapLegend", () => {
  it("says why there are no orange pins instead of naming a colour that is not drawn", () => {
    const text = mapLegend({ dayWord: "2026-11-25", byRoad: true, planned: 1, assignedNoRun: false, delivered: 0, deliveredNoGps: 0, isToday: false });
    expect(text).toContain("Blue: planned stops.");
    expect(text).toContain("No orange pins: no delivery recorded with GPS.");
    expect(text).not.toContain("Orange: where it delivered");
  });

  it("a lorry with stops assigned in Last Mile but no run says so", () => {
    const text = mapLegend({ dayWord: "2026-11-25", byRoad: true, planned: 0, assignedNoRun: true, delivered: 0, deliveredNoGps: 0, isToday: false });
    expect(text).toContain("assigned in Last Mile but no run was opened");
  });
});
