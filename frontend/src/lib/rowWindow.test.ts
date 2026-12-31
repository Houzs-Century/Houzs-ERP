import { describe, expect, it } from "vitest";
import { heightBetween, rememberHeights, rowWindow } from "./rowWindow";

const each = (h: number) => () => h;

describe("rowWindow", () => {
  it("draws the rows on screen plus the spare ones, inside the list", () => {
    expect(rowWindow(1000, each(20), 0, 200, 5)).toEqual({ start: 0, end: 15 });
    expect(rowWindow(1000, each(20), 400, 200, 5)).toEqual({ start: 15, end: 35 });
    expect(rowWindow(12, each(20), 9_000, 200, 5)).toEqual({ start: 7, end: 12 });
    expect(rowWindow(1000, each(20), -900, 200, 5)).toEqual({ start: 0, end: 15 });
    expect(rowWindow(0, each(20), 0, 200, 5)).toEqual({ start: 0, end: 0 });
  });
});

describe("rememberHeights", () => {
  it("sets the height of a row never drawn once, from the first rows measured", () => {
    const known = new Map<string, number>();
    expect(rememberHeights(known, [["a", 20], ["b", 40]], 33)).toBe(30);
    expect(rememberHeights(known, [["b", 40], ["c", 90]], 30)).toBe(30);
    expect(heightBetween(0, 4, (i) => known.get("abcd"[i]) ?? 30)).toBe(180);
  });

  it("starts again when the table was laid out again, not when one row grew", () => {
    const known = new Map([["a", 20], ["b", 20], ["c", 20], ["z", 20]]);
    expect(rememberHeights(known, [["a", 50], ["b", 20], ["c", 20]], 20)).toBe(20);
    expect(known.get("z")).toBe(20);
    expect(rememberHeights(known, [["a", 60], ["b", 60], ["c", 60]], 20)).toBe(60);
    expect(known.has("z")).toBe(false);
  });

  it("ignores rows that have no height yet", () => {
    const known = new Map<string, number>();
    expect(rememberHeights(known, [["a", 0]], 33)).toBe(33);
    expect(known.size).toBe(0);
  });
});
