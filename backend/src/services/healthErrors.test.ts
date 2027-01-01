import { describe, expect, it } from "vitest";
import { errorsSection, type ErrorList } from "./healthErrors";

const NOW = Date.parse("2026-11-08T10:05:00Z");
const HOUR_MS = 3_600_000;
const row = (hash: string, count: number) => ({ hash, kind: "Error on the page", place: "/x", message: hash, count, people: 1, last_at: "2026-11-08T09:00:00Z", crash: false });
const list = (at: number, rows: ErrorList["rows"], total = rows.length): ErrorList => ({ at: new Date(at).toISOString(), total, rows });

describe("errorsSection", () => {
  it("lists today first, with the count of the week, then the older ones once", () => {
    const section = errorsSection(list(NOW, [row("new", 1), row("both", 2)]), list(NOW - HOUR_MS, [row("both", 9), row("old", 5)], 140), "warning", NOW);
    expect(section.rows.map((r) => [r.message, r.count])).toEqual([["new", 1], ["both", 9], ["old", 5]]);
    expect(section).toMatchObject({ status: "warning", total: 140, summary: "140 kinds of error in 7 days, 2 of them in the last 24 hours" });
    expect(section.rows[0]).not.toHaveProperty("hash");
  });

  it("says so when the 7 days were never read or are old", () => {
    for (const week of [null, list(NOW - 4 * HOUR_MS, [row("old", 5)])]) {
      expect(errorsSection(list(NOW, []), week, "ok", NOW)).toMatchObject({ total: 0, rows: [], summary: "No error in 24 hours. The 7 days are not read yet" });
    }
  });

  it("sends at most 100 and keeps the true total", () => {
    const many = Array.from({ length: 100 }, (_, i) => row(`w${i}`, 1));
    const section = errorsSection(list(NOW, [row("new", 1)]), list(NOW, many, 300), "ok", NOW);
    expect(section.rows).toHaveLength(100);
    expect(section.total).toBe(300);
  });
});
