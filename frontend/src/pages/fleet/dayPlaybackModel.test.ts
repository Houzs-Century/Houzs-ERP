import { describe, expect, it } from "vitest";
import { BASE_STEP_MS, fmtStopped, metresBetween, playPlan } from "./dayPlaybackModel";

const f = (lat: number, hhmm: string) => ({ lat, lng: 101, recorded_at: `2026-12-11T${hhmm}:00+08:00` });

describe("playPlan", () => {
  it("cuts the overnight park: starts at the last fix before the first move", () => {
    const fixes = [f(3, "00:07"), f(3.00001, "03:00"), f(3, "06:30"), f(3.003, "06:35"), f(3.006, "06:40")];
    expect(playPlan(fixes).steps).toEqual([2, 3, 4]);
  });
  it("plays a stop shorter than 2 hours fix by fix", () => {
    const fixes = [f(3, "08:00"), f(3.003, "08:05"), f(3.00301, "08:30"), f(3.003, "09:30"), f(3.006, "09:35")];
    const plan = playPlan(fixes);
    expect(plan.steps).toEqual([0, 1, 2, 3, 4]);
    expect(plan.stoppedMin.size).toBe(0);
  });
  it("collapses a stop of 2 hours or more and labels its length", () => {
    const fixes = [f(3, "08:00"), f(3.003, "08:05"), f(3.00301, "09:00"), f(3.003, "10:20"), f(3.006, "10:25")];
    const plan = playPlan(fixes);
    expect(plan.steps).toEqual([0, 1, 3, 4]);
    expect([...plan.stoppedMin]).toEqual([[1, 135]]);
  });
  it("ends a trailing park at the moment the lorry stopped", () => {
    expect(playPlan([f(3, "08:00"), f(3.003, "08:05"), f(3.00301, "18:00")]).steps).toEqual([0, 1]);
  });
  it("handles empty and single fixes", () => {
    expect(playPlan([]).steps).toEqual([]);
    expect(playPlan([f(3, "08:00")]).steps).toEqual([0]);
  });
  it("formats stop length and distance", () => {
    expect(fmtStopped(135)).toBe("2 h 15 min");
    expect(Math.round(metresBetween({ lat: 3, lng: 101 }, { lat: 3.001, lng: 101 }))).toBe(111);
    expect(BASE_STEP_MS).toBeGreaterThan(400);
  });
});
