import { describe, expect, test } from "vitest";
import { isFloorplanTitle, sizeSourcesReady } from "../src/services/floorplanSize";
import type { Env } from "../src/types";

/* Which checklist items can supply the Size (sqm).
 *
 * Owner 2026-09-30: "auto trigger and key in size when there is a size at
 * unfilled floorplan, 3D or Display". Before this, only Display Floor Plan and
 * Blank Floorplan were read, so a measurement printed on the 3D was ignored.
 *
 * This pins the TRIGGER half (which upload starts a read). The candidate query
 * inside detectFloorplanSize uses the same three titles; they are kept next to
 * each other in the source for that reason. */

describe("floorplan size — which uploads trigger a read", () => {
  test("the three size-bearing tasks do", () => {
    for (const title of [
      "Display Floor Plan",
      "Blank Floorplan",
      "3D Design",
      // Operators append their own suffixes; prefix match must survive them.
      "3D Design — final",
      "Display Floor Plan (revised)",
    ]) {
      expect(isFloorplanTitle(title), `${title} must trigger a size read`).toBe(true);
    }
  });

  test("other checklist tasks do not", () => {
    for (const title of [
      "Filled Floorplan", // the post-event one: no booth dimensions on it
      "2D Design",
      "Setup Image",
      "Stock Out Transfer Record",
      "Agreement / Quotation",
      "",
      null,
    ]) {
      expect(isFloorplanTitle(title), `${title} must not trigger a size read`).toBe(false);
    }
  });
});

/* The GATE half (owner 2026-11-26): the auto-read only fires once all three
 * sources are present — a booth number, a Blank Floorplan, and a 3D Design. */
describe("floorplan size — sizeSourcesReady gate", () => {
  const envWith = (row: { booth_no: string | null; blank_n: number; d3_n: number } | null): Env =>
    ({
      DB: {
        prepare: () => ({
          bind: () => ({
            first: async () => row,
          }),
        }),
      },
    }) as unknown as Env;

  test("ready only when booth number + Blank Floorplan + 3D Design all present", async () => {
    expect(await sizeSourcesReady(envWith({ booth_no: "A1", blank_n: 1, d3_n: 1 }), 1)).toBe(true);
    // two of several blank/3D files still counts
    expect(await sizeSourcesReady(envWith({ booth_no: "A1,A2", blank_n: 2, d3_n: 3 }), 1)).toBe(true);
  });

  test("not ready when any one of the three is missing", async () => {
    expect(await sizeSourcesReady(envWith({ booth_no: null, blank_n: 1, d3_n: 1 }), 1)).toBe(false);
    expect(await sizeSourcesReady(envWith({ booth_no: "   ", blank_n: 1, d3_n: 1 }), 1)).toBe(false);
    expect(await sizeSourcesReady(envWith({ booth_no: "A1", blank_n: 0, d3_n: 1 }), 1)).toBe(false);
    expect(await sizeSourcesReady(envWith({ booth_no: "A1", blank_n: 1, d3_n: 0 }), 1)).toBe(false);
    expect(await sizeSourcesReady(envWith(null), 1)).toBe(false);
  });
});
