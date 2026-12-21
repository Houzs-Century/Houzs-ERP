import { describe, expect, test } from "vitest";
import { metresFromAddress, minutesOnSite } from "./drop-facts";
import { stopsFromFixes } from "../../../../shared/src/vendor/scm/lib/gps-stops";

const fix = (lat: number, min: number) => ({ lat, lng: 101.6, recorded_at: new Date(Date.UTC(2026, 10, 20, 2, min)).toISOString() });

describe("metresFromAddress", () => {
  test("distance to the stop, null without GPS on either side", () => {
    expect(metresFromAddress({ lat: 3.1, lng: 101.6 }, { lat: 3.11, lng: 101.6 })).toBeGreaterThan(1000);
    expect(metresFromAddress({ lat: null, lng: null }, { lat: 3.1, lng: 101.6 })).toBeNull();
    expect(metresFromAddress({ lat: 3.1, lng: 101.6 }, null)).toBeNull();
  });
});

describe("minutesOnSite", () => {
  test("the unbroken stay around the POD time, not an earlier visit", () => {
    const fixes = [fix(3.1, 0), fix(3.2, 10), fix(3.1, 20), fix(3.1, 25), fix(3.1, 35), fix(3.3, 40)];
    expect(minutesOnSite({ lat: 3.1, lng: 101.6, at: fixes[3]!.recorded_at }, fixes)).toBe(15);
  });
  test("null with no fix near or no POD GPS", () => {
    expect(minutesOnSite({ lat: 3.5, lng: 101.6, at: "2026-11-20T02:00:00Z" }, [fix(3.1, 0)])).toBeNull();
    expect(minutesOnSite({ lat: null, lng: null, at: "2026-11-20T02:00:00Z" }, [fix(3.1, 0)])).toBeNull();
  });
});

describe("stopsFromFixes", () => {
  const at = (lat: number, min: number, ignition: boolean | null = null) => ({ ...fix(lat, min), ignition, street: null });

  test("2+ fixes within 150 m is a stop; a single passing fix is not", () => {
    const stops = stopsFromFixes([at(3.1, 0), at(3.1005, 5), at(3.1008, 10), at(3.2, 15), at(3.3, 20)]);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({ minutes: 10, approx: false, engineOffMin: null, start: fix(3.1, 0).recorded_at });
  });

  test("engine-off time counts only intervals that start on an ignition-off fix", () => {
    const stops = stopsFromFixes([at(3.1, 0, true), at(3.1, 5, false), at(3.1, 10, false), at(3.1, 15, true), at(3.2, 20, true)]);
    expect(stops[0]).toMatchObject({ minutes: 15, engineOffMin: 10 });
  });

  test("tracker quiet while parked: the stop runs to the next fix and is marked approximate", () => {
    const stops = stopsFromFixes([at(3.2, 0, true), at(3.1, 5, false), at(3.3, 45, true), at(3.4, 50, true)]);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({ lat: 3.1, minutes: 40, approx: true, engineOffMin: 40, end: fix(3.3, 45).recorded_at });
  });

  test("radius is measured from where it stopped, so a slow crawl does not stretch the stop", () => {
    const stops = stopsFromFixes([at(3.1, 0), at(3.1012, 5), at(3.1024, 10)]);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({ minutes: 5, end: fix(3.1012, 5).recorded_at });
  });
});
