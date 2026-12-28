import { describe, expect, it } from "vitest";
import { decidesNotice } from "../middleware/noticeDecided";
import { loadNoticeFacts, seenAsItStands, settleNotices, type NoticeFact } from "./noticeDecisions";

const READER = { id: 7, name: "ZZTEST Mei" };
const fact = (over: Partial<NoticeFact>): NoticeFact => ({
  nid: "n1", kind: "so", dupe: "SO amendment ZZ-SO-1/A1 needs approval", co: 1, doc: "amd-1", no: "ZZ-SO-1",
  state: "waiting", uid: null, who: null, at: null, ...over,
});
const one = (over: Partial<NoticeFact>) => settleNotices([fact(over)], READER).approvals.get("n1")!;

describe("loadNoticeFacts", () => {
  const read = async (userId: number) => {
    const seen = { sql: "", binds: [] as unknown[] };
    const db = { prepare: (q: string) => ({ bind: (...a: unknown[]) => ({ all: async () => { seen.sql = q; seen.binds = a; return { results: [] }; } }) }) };
    await loadNoticeFacts(db, userId, Date.UTC(2026, 11, 28), "", async () => false);
    return seen;
  };

  it("sends the reader and the dates written into the query, so the database plans for that reader", async () => {
    const { sql, binds } = await read(84);
    expect(binds).toEqual([]);
    expect(sql).not.toMatch(/\?\d/);
    expect(sql).toContain("LIKE '%,' || '84'::text || ',%'");
    expect(sql).toContain("'2026-12-28T00:00:00.000Z'");
    expect(sql).toContain("'2026-12-21T00:00:00.000Z'");
  });

  it("refuses a reader id that is not a whole number", async () => {
    await expect(read(Number("1 OR 1=1"))).rejects.toThrow();
  });
});

describe("settleNotices", () => {
  it("a waiting document has no decider, whatever the row carries", () => {
    expect(one({ who: "Ben", at: "2026-12-01T00:00:00.000Z" })).toMatchObject({ state: "waiting", by: null, byMe: false, at: null, docId: "amd-1", docNo: "ZZ-SO-1" });
  });

  it("knows the reader's own decision by user id, and by name where the table keeps only a name", () => {
    expect(one({ state: "approved", uid: 7, who: "Someone" }).byMe).toBe(true);
    expect(one({ state: "approved", uid: 8, who: "ZZTEST Mei" }).byMe).toBe(false);
    expect(one({ kind: "pv", state: "approved", who: "zztest mei " }).byMe).toBe(true);
  });

  it("nobody decided a request that was withdrawn or passed on", () => {
    expect(one({ state: "withdrawn", uid: 7, who: "ZZTEST Mei" })).toMatchObject({ by: null, byMe: false });
    expect(one({ state: "moved", uid: 7, who: "ZZTEST Mei" })).toMatchObject({ by: null, byMe: false });
  });

  it("keeps only the newest notice about the same document and step", () => {
    const { approvals, repeated } = settleNotices([fact({ nid: "new" }), fact({ nid: "old" }), fact({ nid: "other", co: 2 })], READER);
    expect([...approvals.keys()]).toEqual(["new", "other"]);
    expect([...repeated]).toEqual(["old"]);
  });

  it("a notice tied to no company says so", () => {
    expect(one({ kind: "breakdown", co: null }).companyId).toBeNull();
  });
});

describe("seenAsItStands", () => {
  const at = "2026-12-20T10:00:00.000Z";
  it("a decision by someone else is news again after the reader opened the request", () => {
    const a = one({ state: "approved", uid: 8, who: "Ben", at });
    expect(seenAsItStands(a, null)).toBe(false);
    expect(seenAsItStands(a, "2026-12-20T09:59:00.000Z")).toBe(false);
    expect(seenAsItStands(a, "2026-12-20T10:01:00.000Z")).toBe(true);
  });
  it("the reader's own decision is never news", () => {
    expect(seenAsItStands(one({ state: "rejected", uid: 7, at }), null)).toBe(true);
  });
  it("a waiting request is seen once it was opened", () => {
    expect(seenAsItStands(one({}), null)).toBe(false);
    expect(seenAsItStands(one({}), at)).toBe(true);
  });
});

describe("decidesNotice", () => {
  it.each([
    ["PATCH", "/api/scm/so-amendments/a1/approve-so"], ["PATCH", "/api/scm/so-amendments/a1/withdraw"],
    ["PATCH", "/api/scm/po-amendments/a1/reject"], ["POST", "/api/scm/mfg-sales-orders/ZZ-SO-1/cancel-request/approve"],
    ["POST", "/api/scm/payment-backdate-requests/r1/approve"], ["POST", "/api/scm/product-requests/r1/reject"],
    ["PATCH", "/api/scm/product-requests/r1"], ["POST", "/api/scm/payment-vouchers/p1/approve"],
    ["POST", "/api/attendance/leave/4/review"], ["DELETE", "/api/attendance/ot/4"], ["PUT", "/api/hr/overtime/4"],
    ["POST", "/api/scm/payment-vouchers"], ["POST", "/api/scm/delivery-problems/p1/rescheduled"], ["PATCH", "/api/fleet-maintenance/breakdowns/b1"],
    ["PATCH", "/api/assr/7"], ["POST", "/api/assr"], ["POST", "/api/assr/7/transition"], ["POST", "/api/assr/bulk/archive"],
    ["POST", "/api/announcements/a1/reject"], ["POST", "/api/mcp-admin/admin/requests/r1/approve"], ["POST", "/api/mcp-admin/admin/access"],
  ])("%s %s", (method, path) => expect(decidesNotice(method, path)).toBe(true));

  it.each([
    ["GET", "/api/scm/so-amendments/a1/approve-so"], ["POST", "/api/attendance/punch"],
    ["PATCH", "/api/scm/payment-vouchers/p1"], ["POST", "/api/scm/mfg-sales-orders"],
    ["POST", "/api/assr/7/comments"], ["POST", "/api/announcements/a1/ack"],
  ])("not %s %s", (method, path) => expect(decidesNotice(method, path)).toBe(false));
});
