// The planner behind repair-ac-negative-opening-lots.mjs: when the documents
// prove a blank bucket's open lots stand above its movement ledger, and when it
// must refuse.
import { describe, expect, test } from "vitest";
import { planAcNegativeOpeningBucket } from "../scripts/lib/ac-negative-opening-lots-plan.mjs";

const short = (movementId, qty, createdAt = "2026-09-07 15:53:47+00") => ({ movementId, docNo: "AC-BAL-2026-09-07-2221", createdAt, short: qty });
const lot = (lotId, free, receivedAt = "2026-09-10 07:33:35+00") => ({ lotId, receivedAt, free });
// JM-CL JAC WP MP (K) @ KL WAREHOUSE as production read it (run 47532629082):
// AutoCount went live at -3, the go-live re-seed drew 9 of 12, HC-STK-2611-006
// counted 3, then 4 shipped.
const jmclK = (over) => ({
  acOpening: -3, ledgerAtCutAll: -3, docProblems: [], count: { takeNo: "HC-STK-2611-006", counted: 3, after: -4 },
  otherVariantsDisagree: 0, blankLedger: -1, blankLots: 2,
  shorts: [short("cut", 3)], lots: [lot("7777", 2)], ...over,
});

describe("planAcNegativeOpeningBucket", () => {
  test("a negative ledger closes every open lot, never below zero", () => {
    const p = planAcNegativeOpeningBucket(jmclK({}));
    expect(p).toMatchObject({ status: "CLOSE", n: 2 });
    expect(p.slices).toEqual([{ movementId: "cut", docNo: "AC-BAL-2026-09-07-2221", lotId: "7777", qty: 2 }]);
  });
  test("a zero ledger closes the whole surplus, oldest lot first, over several outflows", () => {
    const p = planAcNegativeOpeningBucket(jmclK({
      count: null, blankLedger: 0, blankLots: 5,
      shorts: [short("b", 2, "2026-09-07 15:53:47+00"), short("a", 4, "2026-08-29 12:31:00+00")],
      lots: [lot("new", 9, "2026-11-24 12:56:00+00"), lot("old", 3, "2026-09-07 15:54:00+00")],
    }));
    expect(p).toMatchObject({ status: "CLOSE", n: 5 });
    expect(p.slices.map((s) => [s.movementId, s.lotId, s.qty])).toEqual([["a", "old", 3], ["a", "new", 1], ["b", "new", 1]]);
  });
  test("nothing to do once lots = max(ledger, 0) (re-run inert)", () => {
    expect(planAcNegativeOpeningBucket(jmclK({ blankLots: 0, lots: [] }))).toMatchObject({ status: "NOTHING", n: 0 });
  });
  test("refuses when the ledger at the cutover is not AutoCount's opening", () => {
    expect(planAcNegativeOpeningBucket(jmclK({ ledgerAtCutAll: -2 })).status).toBe("SKIP");
  });
  test("refuses when a document does not support a movement", () => {
    expect(planAcNegativeOpeningBucket(jmclK({ docProblems: ["HC-DO-1 cancelled, nets -1"] })).status).toBe("SKIP");
  });
  test("refuses when the stock take disagrees with the ledger", () => {
    expect(planAcNegativeOpeningBucket(jmclK({ count: { takeNo: "HC-STK-1", counted: 5, after: -4 } })).status).toBe("SKIP");
  });
  test("refuses while another variant disagrees", () => {
    expect(planAcNegativeOpeningBucket(jmclK({ otherVariantsDisagree: 1 })).status).toBe("SKIP");
  });
  test("refuses a surplus larger than the AutoCount shortfall", () => {
    expect(planAcNegativeOpeningBucket(jmclK({ shorts: [short("cut", 1)] })).status).toBe("SKIP");
  });
  test("refuses when hard-bound lines hold the units", () => {
    expect(planAcNegativeOpeningBucket(jmclK({ lots: [lot("7777", 1)] })).status).toBe("SKIP");
  });
});
