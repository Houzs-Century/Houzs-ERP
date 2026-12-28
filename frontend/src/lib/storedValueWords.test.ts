import { describe, expect, it } from "vitest";
import { storedValueWords } from "./storedValueWords";
import { formatDateTime } from "./utils";

describe("storedValueWords", () => {
  it("words a stored code and a computer time", () => {
    expect(storedValueWords("IN_TRANSIT")).toBe("In Transit");
    expect(storedValueWords("2026-12-20T17:30:00+08:00")).toBe(formatDateTime("2026-12-20T17:30:00+08:00"));
  });
  it("leaves what a person typed alone", () => {
    for (const typed of ["SO-2612-0001", "Tan Ah Kow", "SOFA", "BED_2S", "2026-12-20"]) {
      expect(storedValueWords(typed)).toBe(typed);
    }
  });
});
