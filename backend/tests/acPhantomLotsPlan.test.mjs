// The planner behind repair-ac-outflow-phantom-lots.mjs: which open lots an
// AutoCount cutover outflow should have drawn, and when it must refuse.
import { describe, expect, test } from "vitest";
import { planAcPhantomBucket } from "../scripts/lib/ac-phantom-lots-plan.mjs";

const short = (movementId, qty, createdAt = "2026-08-29 12:32:00+00") => ({ movementId, docNo: "AC-BAL-2026-08-09", createdAt, short: qty });
const acLot = (lotId, free, receivedAt = "2026-08-29 13:54:00+00") => ({ lotId, receivedAt, free });
// SQUARE PILLOW @ KL WAREHOUSE as production read it (run 47526562290).
const pillow = (over) => ({
  acOpening: 59, ledgerAtCutAll: 59, ledgerAtCutBlank: 59, lotsAtCutBlank: 220, blankLedger: 36, blankLots: 197,
  shorts: [short("m1", 21, "2026-08-29 12:31:00+00"), short("m2", 36), short("m3", 44), short("m4", 60)],
  acLots: [acLot("b3ef", 182), acLot("1601", 12, "2026-09-07 15:54:00+00")], ...over,
});

describe("planAcPhantomBucket", () => {
  test("closes exactly the 161 units the outflows never drew, oldest lot first", () => {
    const p = planAcPhantomBucket(pillow({}));
    expect(p).toMatchObject({ status: "CLOSE", n: 161 });
    expect(p.slices.every((s) => s.lotId === "b3ef")).toBe(true);
    expect(p.slices.map((s) => [s.movementId, s.qty])).toEqual([["m1", 21], ["m2", 36], ["m3", 44], ["m4", 60]]);
  });
  test("spills into the next lot when the oldest cannot cover", () => {
    const p = planAcPhantomBucket(pillow({ acLots: [acLot("b3ef", 150), acLot("1601", 12, "2026-09-07 15:54:00+00")] }));
    expect(p.slices.filter((s) => s.lotId === "1601").reduce((a, s) => a + s.qty, 0)).toBe(11);
  });
  test("nothing to do once every outflow drew what it took (re-run inert)", () => {
    expect(planAcPhantomBucket(pillow({ shorts: [], blankLots: 36, lotsAtCutBlank: 59 }))).toMatchObject({ status: "NOTHING", n: 0 });
  });
  test("refuses when the ledger at the cutover is not AutoCount's opening", () => {
    expect(planAcPhantomBucket(pillow({ ledgerAtCutAll: 58 })).status).toBe("SKIP");
  });
  test("refuses when the gap today is not exactly the short outflows", () => {
    expect(planAcPhantomBucket(pillow({ blankLots: 196 })).status).toBe("SKIP");
  });
  test("refuses when the gap did not already stand at the cutover", () => {
    expect(planAcPhantomBucket(pillow({ lotsAtCutBlank: 59 })).status).toBe("SKIP");
  });
  test("refuses a negative blank ledger", () => {
    expect(planAcPhantomBucket(pillow({ blankLedger: -1, blankLots: 160 })).status).toBe("SKIP");
  });
  test("never takes units a live hard-bound line holds", () => {
    expect(planAcPhantomBucket(pillow({ acLots: [acLot("b3ef", 100), acLot("1601", 12)] }))).toMatchObject({ status: "SKIP" });
  });
  test("refuses without an AutoCount opening balance", () => {
    expect(planAcPhantomBucket(pillow({ acOpening: null })).status).toBe("SKIP");
  });
});
