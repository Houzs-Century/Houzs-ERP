// Pins the SCOPE of apply-so-sofa-variant-drift.mjs: which (demand key, lot key)
// pairs are a cosmetic realign and which are a finding the tool must refuse.
// Lives here (not beside the lib) because backend test discovery walks only
// tests/ and src/ (scripts/lib/classify-tests.mjs), so this is where a test that
// GATES CI goes; it imports the pure logic from scripts/lib per the house rule
// "anything a test imports lives in backend/scripts/lib/".
import { describe, test, expect } from "vitest";
import {
  classifyDrift,
  repairVariants,
  canonicalKey,
  keysCosmeticallyEqual,
} from "../scripts/lib/sofa-variant-drift.mjs";

describe("sofa-variant-drift", () => {
  test("invented Default leg: strip it to match the lot (HC-SO-011660)", () => {
    const demand = "fabriccode=gd2502-09|seatheight=30|legheight=default";
    const lot = "fabriccode=gd2502-09|seatheight=30";
    const v = classifyDrift(demand, lot);
    expect(v.verdict).toBe("REPAIR");
    expect(v.edits).toEqual([{ slug: "legheight", op: "remove" }]);
    expect(
      repairVariants({ fabricCode: "GD2502-09", seatHeight: "30", legHeight: "Default" }, v.edits),
    ).toEqual({ fabricCode: "GD2502-09", seatHeight: "30" });
  });

  test("stray inch-mark seat: align to the lot's value and clear the POS alias (HC-SO-009708)", () => {
    const demand = 'fabriccode=hr805-90|seatheight=28"';
    const lot = "fabriccode=hr805-90|seatheight=28";
    const v = classifyDrift(demand, lot);
    expect(v.verdict).toBe("REPAIR");
    expect(v.edits).toEqual([{ slug: "seatheight", op: "set", value: "28" }]);
    // `depth` is the POS alias for seatHeight; it must be cleared so it cannot
    // shadow the corrected value in computeVariantKey's `seatHeight ?? depth`.
    expect(
      repairVariants({ fabricCode: "HR805-90", seatHeight: '28"', depth: '28"' }, v.edits),
    ).toEqual({ fabricCode: "HR805-90", seatHeight: "28" });
  });

  test("two cosmetic drifts on one line repair together", () => {
    const v = classifyDrift('fabriccode=x|seatheight=28"|legheight=default', "fabriccode=x|seatheight=28");
    expect(v.verdict).toBe("REPAIR");
    expect(new Set(v.edits.map((e) => e.slug))).toEqual(new Set(["seatheight", "legheight"]));
  });

  test("identical keys are AGREE, never a write", () => {
    expect(classifyDrift("fabriccode=x|seatheight=28", "fabriccode=x|seatheight=28").verdict).toBe("AGREE");
  });

  describe("refusals — a real spec difference is a finding, not a repair", () => {
    test("a different seat height (28 vs 30)", () => {
      expect(classifyDrift("fabriccode=x|seatheight=28", "fabriccode=x|seatheight=30").verdict).toBe("REFUSE");
    });
    test('"Default" leg vs a real "No Leg"', () => {
      expect(classifyDrift("fabriccode=x|legheight=default", "fabriccode=x|legheight=no leg").verdict).toBe("REFUSE");
    });
    test('a 27" the stock does not share (27" vs 28)', () => {
      expect(classifyDrift('fabriccode=x|seatheight=27"', "fabriccode=x|seatheight=28").verdict).toBe("REFUSE");
    });
    test("a different fabric colour", () => {
      expect(classifyDrift("fabriccode=ch141-08|seatheight=30", "fabriccode=ch141-05|seatheight=30").verdict).toBe("REFUSE");
    });
  });

  describe("canonicalKey only de-marks height values, never specials", () => {
    test("drops invented leg and strips a height inch-mark", () => {
      expect(canonicalKey('fabriccode=x|seatheight=28"|legheight=default')).toBe("fabriccode=x|seatheight=28");
    });
    test("keeps an inch-mark that lives inside a special (it is part of the text)", () => {
      const k = 'fabriccode=x|seatheight=30|special=seat behind extend 4"';
      expect(canonicalKey(k)).toContain('special=seat behind extend 4"');
    });
    test("is order-insensitive", () => {
      expect(keysCosmeticallyEqual("seatheight=30|fabriccode=x", "fabriccode=x|seatheight=30")).toBe(true);
    });
  });
});
