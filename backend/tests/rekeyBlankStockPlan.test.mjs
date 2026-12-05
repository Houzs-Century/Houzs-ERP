// The planner behind rekey-blank-stock.mjs: how many units move from the blank
// variant to the full variant, from which blank lots, and when it must refuse.
import { describe, expect, test } from "vitest";
import { fifoSlices, planRekeyAll, planRekeyBucket } from "../scripts/lib/rekey-blank-stock-plan.mjs";

const lot = (id, qty, receivedAt, cost = 100) => ({ id, qtyRemaining: qty, receivedAt, unitCostSen: cost, sourceDocNo: `AC-BAL-${id}`, batchNo: null });
const bucket = (over) => ({
  warehouseId: "wh-kl", itemCode: "CODY-(Q)", evidenceFound: true, foreignLots: false,
  stolenOpen: 1, heldOther: 0, mirrorShipped: 2, fullBal: -1, fullLots: 0, uncosted: 1, priorRekeyQty: 0,
  blankBal: 32, blankLots: [lot("a", 34, "2026-08-29T00:00:00.000000")], ...over,
});

describe("fifoSlices", () => {
  test("takes the oldest lot first, then by id, across lots", () => {
    const lots = [lot("b", 5, "2026-09-07T00:00:00.000000"), lot("z", 1, "2026-08-29T00:00:00.000000"), lot("c", 1, "2026-08-29T00:00:00.000000")];
    expect(fifoSlices(lots, 3).map((s) => [s.lotId, s.qty])).toEqual([["c", 1], ["z", 1], ["b", 1]]);
  });
  test("null when the lots cannot cover", () => {
    expect(fifoSlices([lot("a", 2, "2026-08-29")], 3)).toBeNull();
  });
});

describe("planRekeyBucket", () => {
  test("swallowed unit plus the full-variant deficit (HC-SO-012951's bucket: 1 + 1)", () => {
    const p = planRekeyBucket(bucket({}));
    expect(p).toMatchObject({ status: "REKEY", n: 2, nQty: 2, nLots: 2 });
    expect(p.slices).toEqual([expect.objectContaining({ lotId: "a", qty: 2, unitCostSen: 100 })]);
  });
  test("no deficit: just the swallowed unit (HC-SO-006904's bucket)", () => {
    expect(planRekeyBucket(bucket({ fullBal: 0, uncosted: 0 }))).toMatchObject({ status: "REKEY", n: 1 });
  });
  test("after apply the same bucket plans nothing", () => {
    // full ledger -1 + 2 = 1; lots 0 + 2 - 1 retro-costed = 1, uncosted 0
    expect(planRekeyBucket(bucket({ fullBal: 1, fullLots: 1, uncosted: 0 }))).toMatchObject({ status: "NOTHING", n: 0 });
  });
  test("a bucket this tool already re-keyed is never re-keyed again", () => {
    expect(planRekeyBucket(bucket({ fullBal: 1, fullLots: 1, uncosted: 0, priorRekeyQty: 2 }))).toMatchObject({ status: "NOTHING" });
    expect(planRekeyBucket(bucket({ priorRekeyQty: 2 }))).toMatchObject({ status: "SKIP", n: 0 });
  });
  test("refuses when the two full-variant ledgers disagree", () => {
    const p = planRekeyBucket(bucket({ stolenOpen: 2, fullBal: -1, fullLots: 0, uncosted: 2 }));
    expect(p.status).toBe("SKIP");
    expect(p.reasons[0]).toMatch(/ledgers disagree: qty ledger needs 3, lot ledger needs 4/);
  });
  test("refuses when blank ledger or blank lots cannot cover N", () => {
    expect(planRekeyBucket(bucket({ blankBal: 1 })).reasons).toEqual(["blank ledger 1 < 2"]);
    expect(planRekeyBucket(bucket({ blankLots: [lot("a", 1, "2026-08-29")] })).reasons).toEqual(["blank open lots 1 < 2"]);
  });
  test("refuses without evidence or with another company's lots in the bucket", () => {
    expect(planRekeyBucket(bucket({ evidenceFound: false })).status).toBe("SKIP");
    expect(planRekeyBucket(bucket({ foreignLots: true })).status).toBe("SKIP");
  });
  test("a unit another order's PO put in the full variant is not counted as given back (case 12, SQUARE PILLOW ch141-05)", () => {
    // HC-PO-2610-319's 3 units went to an old DO; the 1 on hand is HC-SO-011561's (HC-PO-2610-249).
    const p = planRekeyBucket(bucket({ stolenOpen: 3, heldOther: 1, mirrorShipped: 3, fullBal: 1, fullLots: 1, uncosted: 0 }));
    expect(p).toMatchObject({ status: "REKEY", n: 3, nQty: 3, nLots: 3 });
  });
  test("swallowed through a FIFO cascade, 1 unit held for another line (cases 14/15, JAGER-(Q) 4in leg)", () => {
    const p = planRekeyBucket(bucket({ stolenOpen: 2, heldOther: 1, mirrorShipped: 2, fullBal: 1, fullLots: 1, uncosted: 0 }));
    expect(p).toMatchObject({ status: "REKEY", n: 2 });
    // after apply: ledger 3 = 2 owed + 1 held
    expect(planRekeyBucket(bucket({ stolenOpen: 2, heldOther: 1, mirrorShipped: 2, fullBal: 3, fullLots: 3, uncosted: 0 }))).toMatchObject({ status: "NOTHING" });
  });
  test("refuses to move more than the mirror-received units this bucket shipped", () => {
    const p = planRekeyBucket(bucket({ stolenOpen: 2, heldOther: 1, mirrorShipped: 1, fullBal: 1, fullLots: 1, uncosted: 0 }));
    expect(p.status).toBe("SKIP");
    expect(p.reasons).toEqual(["only 1 unit(s) shipped from this bucket for mirror-received order lines < 2"]);
  });
  test("heldOther and mirrorShipped are required", () => {
    expect(() => planRekeyBucket(bucket({ heldOther: undefined }))).toThrow(/heldOther is required/);
    expect(() => planRekeyBucket(bucket({ mirrorShipped: null }))).toThrow(/mirrorShipped is required/);
  });
  test("an order line already filled from stock owes nothing (full variant already holds it)", () => {
    expect(planRekeyBucket(bucket({ stolenOpen: 0, fullBal: 0, uncosted: 0 }))).toMatchObject({ status: "NOTHING" });
  });
});

describe("planRekeyAll", () => {
  test("two full variants of one item share the blank pool, in order", () => {
    const shared = [lot("a", 3, "2026-08-29"), lot("b", 5, "2026-09-07")];
    const [one, two] = planRekeyAll([
      bucket({ blankBal: 6, blankLots: shared }),
      bucket({ stolenOpen: 1, fullBal: -2, uncosted: 2, mirrorShipped: 3, blankBal: 6, blankLots: shared }),
    ]).map((b) => b.plan);
    expect(one.slices.map((s) => [s.lotId, s.qty])).toEqual([["a", 2]]);
    expect(two.slices.map((s) => [s.lotId, s.qty])).toEqual([["a", 1], ["b", 2]]);
  });
  test("the pool's ledger runs out before its lots do", () => {
    const shared = [lot("a", 10, "2026-08-29")];
    const plans = planRekeyAll([bucket({ blankBal: 3, blankLots: shared }), bucket({ blankBal: 3, blankLots: shared })]).map((b) => b.plan);
    expect(plans.map((p) => p.status)).toEqual(["REKEY", "SKIP"]);
    expect(plans[1].reasons).toEqual(["blank ledger 1 < 2"]);
  });
});
