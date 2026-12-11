import { describe, expect, it } from "vitest";
import { BASE_STEP_MS, metresBetween, playSteps } from "./dayPlaybackModel";

const p = (lat: number, lng: number) => ({ lat, lng });

describe("playSteps", () => {
  it("collapses a parked stretch into one step", () => {
    const fixes = [p(3.0, 101.0), p(3.001, 101.0), p(3.00101, 101.0), p(3.00102, 101.00001), p(3.00101, 101.0), p(3.003, 101.0)];
    expect(playSteps(fixes)).toEqual([0, 1, 5]);
  });
  it("cuts the overnight park: starts at the last fix before the first move", () => {
    const night = [p(3, 101), p(3.00001, 101), p(3, 101.00001), p(3.00001, 101)];
    expect(playSteps([...night, p(3.003, 101), p(3.006, 101)])).toEqual([3, 4, 5]);
  });
  it("ends a trailing park at the moment the lorry stopped", () => {
    expect(playSteps([p(3, 101), p(3.002, 101), p(3.00201, 101)])).toEqual([0, 1]);
  });
  it("handles empty and single fixes", () => {
    expect(playSteps([])).toEqual([]);
    expect(playSteps([p(3, 101)])).toEqual([0]);
  });
  it("measures about 111 m per 0.001 degree of latitude", () => {
    expect(Math.round(metresBetween(p(3, 101), p(3.001, 101)))).toBe(111);
  });
  it("steps slower than the old 400 ms", () => {
    expect(BASE_STEP_MS).toBeGreaterThan(400);
  });
});
