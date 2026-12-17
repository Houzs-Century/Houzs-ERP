import { describe, expect, test } from "vitest";
import {
  aboutDuration, arrivalMinutes, inMiddle, closedLine, minutesSince, progressStep, rowLine, shortDuration, stopsBefore, type TrackedDo,
} from "./so-live-lorries";

const base: TrackedDo = {
  doId: "1", doNumber: "HC-DO-2612-088", state: "before", date: "2026-12-15", timeRange: "2pm – 4pm",
  departedAt: null, arrivedAt: null, deliveredAt: null,
  lorry: { id: "L1", plate: "VQE 9058", driver: "Ahmad", startedAt: null }, live: null,
};

describe("so-live-lorries formatting", () => {
  test("arrival = Google drive legs plus unloading at each earlier stop", () => {
    expect(arrivalMinutes([1500], [])).toBe(25);
    expect(arrivalMinutes([1200, 900], [45])).toBe(80);
    expect(aboutDuration(80)).toBe("About 1 h 20 min");
    expect(aboutDuration(25)).toBe("About 25 min");
    expect(aboutDuration(120)).toBe("About 2 h");
    expect(shortDuration(16)).toBe("16 min");
    expect(shortDuration(80)).toBe("1 h 20 min");
  });
  test("one short line per DO row in the card", () => {
    const today = "2026-12-15";
    expect(rowLine({ ...base, state: "live" }, today)).toBe("Lorry VQE 9058");
    expect(rowLine(base, today)).toBe("Today · 2pm – 4pm · Lorry VQE 9058");
    expect(rowLine({ ...base, state: "unassigned", lorry: null, date: null, timeRange: null }, today)).toBe("No lorry yet");
    expect(rowLine({ ...base, state: "arrived", arrivedAt: "2026-12-15T04:35:00Z" }, today)).toBe("Arrived 12:35");
    expect(rowLine({ ...base, state: "later", lorry: null, date: null, timeRange: null }, today)).toBe("No date yet");
  });
  test("times and days use the one date rule, in Malaysia time", () => {
    expect(closedLine({ ...base, state: "arrived", arrivedAt: "2026-12-15T04:35:00Z" }, "2026-12-15")).toContain("tapped Arrived at 12:35.");
  });
  test("minutes since never negative", () => {
    const now = Date.parse("2026-12-15T03:00:00Z");
    expect(minutesSince("2026-12-15T02:42:00Z", now)).toBe(18);
    expect(minutesSince("2026-12-15T03:05:00Z", now)).toBe(0);
  });
  test("count of earlier stops", () => {
    expect(stopsBefore(1)).toBe("1 stop before yours");
    expect(stopsBefore(2)).toBe("2 stops before yours");
  });
  test("closed lines follow the Penpot v2 copy", () => {
    expect(closedLine(base, "2026-12-15")).toBe("Today · 2pm – 4pm. Lorry VQE 9058 has not started driving today. The map opens by itself when it does.");
    expect(closedLine({ ...base, state: "later", date: "2026-12-16" }, "2026-12-15")).toBe("2026/12/16 · 2pm – 4pm. The map opens on the delivery day, when the lorry starts driving.");
    expect(closedLine({ ...base, state: "delivered", deliveredAt: "2026-12-12T03:42:00Z" }, "2026-12-15")).toBe("Delivered on 2026/12/12 at 11:42. Map closed.");
    expect(closedLine({ ...base, state: "arrived", arrivedAt: "2026-12-15T03:05:00Z" }, "2026-12-15")).toContain("tapped Arrived at 11:05");
  });
  test("progress step", () => {
    expect(progressStep(base)).toBe(0);
    expect(progressStep({ ...base, state: "live", live: { headingHere: true, position: null, driven: [], customer: null, earlier: [] } })).toBe(1);
    expect(progressStep({ ...base, state: "arrived" })).toBe(2);
    expect(progressStep({ ...base, state: "delivered" })).toBe(3);
  });
});

describe("inMiddle: the map pans to a picked lorry only when it is off the middle half of the view", () => {
  const view = { north: 4, east: 102, south: 3, west: 101 };
  test("a lorry near the centre is in the middle", () => {
    expect(inMiddle({ lat: 3.5, lng: 101.5 }, view, 0.5)).toBe(true);
    expect(inMiddle({ lat: 3.74, lng: 101.26 }, view, 0.5)).toBe(true);
  });
  test("a lorry near an edge, or off the map, is not", () => {
    expect(inMiddle({ lat: 3.9, lng: 101.5 }, view, 0.5)).toBe(false);
    expect(inMiddle({ lat: 3.5, lng: 101.1 }, view, 0.5)).toBe(false);
    expect(inMiddle({ lat: 5, lng: 101.5 }, view, 0.5)).toBe(false);
  });
});
