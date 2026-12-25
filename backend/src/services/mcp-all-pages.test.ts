import { describe, expect, it } from "vitest";
import { ALL_PAGES_MAX_PAGES, ALL_PAGES_MAX_ROWS, joinedReply, pageShape, readAllPages, type PageRead } from "./mcp-all-pages";
import * as ratelimit from "./mcp-ratelimit";
import { RATE_PER_MINUTE } from "./mcp-ratelimit";

const rowsOf = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: from + i }));

function pagedList(totalRows: number, size: number, withTotal = true) {
  const asked: number[] = [];
  const read = async (page: number): Promise<PageRead> => {
    asked.push(page);
    const start = (page - 1) * size;
    const n = Math.max(0, Math.min(size, totalRows - start));
    return { ok: true, value: { data: rowsOf(start + 1, n), ...(withTotal ? { total: totalRows } : {}), page } };
  };
  return { read, asked };
}

describe("MCP limits (Lim 2026-12-12; the day ceiling removed, owner 2026-12-25)", () => {
  it("allows 60 lookups a minute and nothing caps the day", () => {
    expect(RATE_PER_MINUTE).toBe(60);
    expect(Object.keys(ratelimit)).not.toContain("RATE_PER_DAY");
    expect(Object.keys(ratelimit)).not.toContain("DAILY_LIMIT_REACHED");
  });
});

describe("pageShape", () => {
  it("finds the row list and the total", () => {
    expect(pageShape({ data: [1, 2], tags: [1], total: 9 })).toEqual({ rows: [1, 2], key: "data", total: 9 });
    expect(pageShape([1, 2, 3])).toEqual({ rows: [1, 2, 3], key: null, total: null });
    expect(pageShape({ ok: true })).toBeNull();
  });
});

describe("readAllPages", () => {
  it("reads every page of a 120-row list in pages of 50 and stops at the total", async () => {
    const l = pagedList(120, 50);
    const r = await readAllPages(l.read, 1);
    expect(r.ok && r.rows.length).toBe(120);
    expect(l.asked).toEqual([1, 2, 3]);
    const joined = r.ok ? (joinedReply(r) as { allPages: { nextPage: number | null; total: number }; data: unknown[]; total: number }) : null;
    expect(joined?.data).toHaveLength(120);
    expect(joined?.allPages).toMatchObject({ total: 120, nextPage: null });
  });

  it("stops on an exact multiple without a total when the next page is empty", async () => {
    const l = pagedList(100, 50, false);
    const r = await readAllPages(l.read, 1);
    expect(r.ok && r.rows.length).toBe(100);
    expect(l.asked).toEqual([1, 2, 3]);
  });

  it("stops when the endpoint ignores the page parameter and does not double the rows", async () => {
    const r = await readAllPages(async () => ({ ok: true, value: { data: rowsOf(1, 50) } }), 1);
    expect(r.ok && r.rows.length).toBe(50);
    expect(r.ok && r.stoppedBecause).toMatch(/ignores the page parameter/);
  });

  it("caps at the row limit and says where to continue", async () => {
    const l = pagedList(5000, 500);
    const r = await readAllPages(l.read, 1);
    expect(r.ok && r.rows.length).toBe(ALL_PAGES_MAX_ROWS);
    const joined = r.ok ? (joinedReply(r) as { allPages: { nextPage: number | null } }) : null;
    expect(joined?.allPages.nextPage).toBe(5);
  });

  it("caps at the page limit", async () => {
    const l = pagedList(100_000, 10, false);
    const r = await readAllPages(l.read, 1);
    expect(r.ok && r.pagesRead).toBe(ALL_PAGES_MAX_PAGES);
  });

  it("passes the first page's refusal through", async () => {
    const r = await readAllPages(async () => ({ ok: false, status: 403, message: "Not available to your role", note: "no permission" }), 1);
    expect(r).toMatchObject({ ok: false, status: 403 });
  });

  it("refuses a reply that is not a list", async () => {
    const r = await readAllPages(async () => ({ ok: true, value: { status: "ok" } }), 1);
    expect(r).toMatchObject({ ok: false, status: 400 });
  });
});
