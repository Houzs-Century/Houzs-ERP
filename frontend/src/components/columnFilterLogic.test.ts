import { describe, expect, it } from "vitest";
import {
  datePresetRange, docInRange, docMatchesFind, docRange, docRangeLabel, docTemplate, looksLikeDocNoColumn,
  numberInRange, parseBound, rawCellStrings, resolveDoc,
} from "./columnFilterLogic";

const SO = { pre: "HC-SO-", yymm: "2612", seq: "010", serialPre: "HC-SO-" };

describe("document number find", () => {
  it("matches the normalised text anywhere in the number", () => {
    expect(docMatchesFind("HC-SO-2612-005", "2612-005")).toBe(true);
    expect(docMatchesFind("HC-SO-013255", "13255")).toBe(true);
    expect(docMatchesFind("HC-SO-2612-005", "so 2612")).toBe(true);
    expect(docMatchesFind("HC-SO-2612-005", "2611")).toBe(false);
  });
});

describe("document number resolve", () => {
  it("fills the prefix and month from the column", () => {
    expect(resolveDoc("2612-001", SO, false)).toBe("HC-SO-2612-001");
    expect(resolveDoc("030", SO, true)).toBe("HC-SO-2612-030");
    expect(resolveDoc("13255", SO, false)).toBe("HC-SO-013255");
    expect(resolveDoc("", SO, false)).toBe("");
  });
  it("reads a bare month as the whole month", () => {
    expect(resolveDoc("2611", SO, false)).toBe("HC-SO-2611-000");
    expect(resolveDoc("2612", SO, true)).toBe("HC-SO-2612-999");
  });
  it("letters typed first switch the document", () => {
    expect(resolveDoc("DO 2612-001", SO, false)).toBe("HC-DO-2612-001");
    expect(resolveDoc("2990-SO-2612-001", SO, false)).toBe("2990-SO-2612-001");
    expect(resolveDoc("2990-SO 2611", SO, true)).toBe("2990-SO-2611-999");
  });
  it("a range reads its To end against its From end", () => {
    expect(docRange("2612-001", "030", SO)).toEqual(["HC-SO-2612-001", "HC-SO-2612-030"]);
    expect(docRange("2611", "2612", SO)).toEqual(["HC-SO-2611-000", "HC-SO-2612-999"]);
    expect(docRange("DO 2611-005", "020", SO)).toEqual(["HC-DO-2611-005", "HC-DO-2611-020"]);
  });
});

describe("document number range match", () => {
  it("keeps the same kind and shape between the ends", () => {
    expect(docInRange("HC-SO-2612-015", "HC-SO-2612-001", "HC-SO-2612-030")).toBe(true);
    expect(docInRange("HC-SO-2612-031", "HC-SO-2612-001", "HC-SO-2612-030")).toBe(false);
    expect(docInRange("HC-DO-2612-015", "HC-SO-2612-001", "HC-SO-2612-030")).toBe(false);
    expect(docInRange("HC-SO-013255", "HC-SO-2612-001", "HC-SO-2612-030")).toBe(false);
    expect(docInRange("HC-SO-2611-300", "HC-SO-2611-000", "HC-SO-2612-999")).toBe(true);
    expect(docInRange("HC-SO-2612-1001", "HC-SO-2612-001", "HC-SO-2612-999")).toBe(false);
  });
  it("labels the To end short when only the number differs", () => {
    expect(docRangeLabel("HC-SO-2612-001", "HC-SO-2612-030")).toBe("HC-SO-2612-001 to 030");
    expect(docRangeLabel("HC-SO-2611-000", "HC-SO-2612-999")).toBe("HC-SO-2611-000 to HC-SO-2612-999");
  });
});

describe("document number columns", () => {
  it("are found by their values, 2990 included", () => {
    expect(looksLikeDocNoColumn(["HC-SO-2612-005", "HC-SO-013255", "2990-PO-2611-004", "—"])).toBe(true);
    expect(looksLikeDocNoColumn(["Chai Min Yeaw", "Ryan Koo"])).toBe(false);
    expect(looksLikeDocNoColumn([])).toBe(false);
  });
  it("take the commonest shape as the template", () => {
    expect(docTemplate(["HC-SO-2612-005", "HC-SO-2612-004", "HC-SO-013255"])).toMatchObject({ pre: "HC-SO-", yymm: "2612" });
  });

  it("never takes the AutoCount serial prefix for a dated number (Sales Orders sorted A to Z, 2026-12-10)", () => {
    const page = ["SO-000013", "SO-000015", "SO-000021", "SO-000035", "HC-SO-2612-005"];
    expect(docRange("2612-001", "030", docTemplate(page))).toEqual(["HC-SO-2612-001", "HC-SO-2612-030"]);
    const oldOnly = docTemplate(["SO-000013", "SO-000015", ...rawCellStrings([{ doc_no: "HC-SO-000013" }, { doc_no: "HC-SO-000015" }, { doc_no: null }], "doc_no")]);
    expect(docRange("2612-001", "030", oldOnly)).toEqual(["HC-SO-2612-001", "HC-SO-2612-030"]);
    expect(resolveDoc("13", oldOnly, false)).toBe("HC-SO-013");
  });
});

describe("date quick ranges", () => {
  const today = "2026-12-10";
  it("cover the eight ranges", () => {
    expect(datePresetRange("today", today)).toEqual({ from: today, to: today });
    expect(datePresetRange("yesterday", today)).toEqual({ from: "2026-12-09", to: "2026-12-09" });
    expect(datePresetRange("tomorrow", today)).toEqual({ from: "2026-12-11", to: "2026-12-11" });
    expect(datePresetRange("thisWeek", today)).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(datePresetRange("thisMonth", today)).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(datePresetRange("lastMonth", today)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(datePresetRange("last30", today)).toEqual({ from: "2026-11-11", to: today });
    expect(datePresetRange("overdue", today)).toEqual({ to: "2026-12-09" });
  });
  it("roll over the year", () => {
    expect(datePresetRange("lastMonth", "2027-01-05")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });
});

describe("number range", () => {
  it("reads Min / Max and judges a value", () => {
    expect(parseBound("")).toBeNull();
    expect(parseBound("abc")).toBeNull();
    expect(parseBound("1500")).toBe(1500);
    expect(numberInRange(1200, 1000, 2000)).toBe(true);
    expect(numberInRange(2500, 1000, 2000)).toBe(false);
    expect(numberInRange(500, null, 1000)).toBe(true);
    expect(numberInRange(null, null, null)).toBe(false);
  });
});
