import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { postcodeCandidates } from "../vendor/scm/lib/postcode-in-address";
import { hasUnsafeText, oneLine } from "../../../shared/src/lib/safe-text";

const LOOKS_BACKWARDS = /\(\?<[=!]/;
const sources = ["src", "../shared/src", "../pos/src"].flatMap((folder) => {
  const root = resolve(process.cwd(), folder);
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => join(root, name));
});

describe("an iPhone before iOS 16.4 can open every page", () => {
  it("no screen looks backwards in a pattern, which such a phone cannot read", () => {
    expect(sources.length).toBeGreaterThan(1000);
    expect(sources.filter((file) => LOOKS_BACKWARDS.test(readFileSync(file, "utf8")))).toEqual([]);
  });

  it("a postcode is five digits standing alone", () => {
    expect(postcodeCandidates("12 Jalan 3, 47100 Puchong", "0123456789 / 81100", null, undefined, "471001")).toEqual(["47100", "81100"]);
  });

  it("joined letters and pictures stay whole, a hidden character is written out", () => {
    const family = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}";
    for (const kept of [family, "\u2764\ufe0f", "1\ufe0f\u20e3", "\u{1f44d}\u{1f3fd}", "\u0915\u094d\u200d\u0937", "\u4e2d\u6587"]) {
      expect(oneLine(kept)).toBe(kept);
      expect(hasUnsafeText(kept)).toBe(false);
    }
    expect(oneLine("RM 10\u202e01")).toBe("RM 10\\u202e01");
    expect(oneLine("a\u200db")).toBe("a\\u200db");
    expect(oneLine("\u061c\u200c")).toBe("\\u061c\\u200c");
  });
});
