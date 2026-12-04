import { describe, expect, it } from "vitest";
import { playFrames } from "./DayPlayback";
import { mapLegend } from "./LorryTodayRoute";

const fix = (min: number, kmh: number | null) => ({ lat: 3, lng: 101, recorded_at: new Date(Date.UTC(2026, 10, 25, 1, min)).toISOString(), speed_kmh: kmh });

describe("playFrames", () => {
  it("a long stop plays as one step and says how long it stood", () => {
    const fixes = [fix(0, 40), fix(5, 0), fix(10, 0), fix(15, 0), fix(20, 0), fix(25, 30), fix(30, 0)];
    expect(playFrames(fixes)).toEqual([
      { at: 0, stoppedMin: null },
      { at: 1, stoppedMin: 15 },
      { at: 5, stoppedMin: null },
      { at: 6, stoppedMin: null },
    ]);
  });

  it("a day of driving keeps every fix", () => {
    const fixes = [fix(0, 20), fix(5, 30), fix(10, 25)];
    expect(playFrames(fixes).map((f) => f.at)).toEqual([0, 1, 2]);
  });
});

describe("mapLegend", () => {
  it("says why there are no orange pins instead of naming a colour that is not drawn", () => {
    const text = mapLegend({ dayWord: "2026-11-25", byRoad: true, planned: 1, delivered: 0, deliveredNoGps: 0, isToday: false });
    expect(text).toContain("Blue: planned stops.");
    expect(text).toContain("No orange pins: no delivery recorded with GPS.");
    expect(text).not.toContain("Orange: where it delivered");
  });
});
