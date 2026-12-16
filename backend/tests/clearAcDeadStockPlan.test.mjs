// The planner behind clear-ac-dead-stock.mjs: a bucket is cleared only when
// the FIFO trigger would take exactly AutoCount opening units.
import { describe, expect, it } from "vitest";
import { planClearBucket, fifoSlices } from "../scripts/lib/clear-ac-dead-stock-plan.mjs";

const lot = (id, qtyRemaining, receivedAt, over = {}) => ({ id, qtyRemaining, receivedAt, isAc: true, isDs: false, pinned: false, ...over });

describe("planClearBucket", () => {
  it("clears the approved units when the oldest lots are opening lots", () => {
    const p = planClearBucket({
      lots: [lot("b", 2, "2025-01-01"), lot("a", 1, "2024-01-01"), lot("po", 1, "2026-10-01", { isAc: false })],
      approved: [{ lotId: "a", clear: 1 }, { lotId: "b", clear: 2 }],
      alreadyCleared: false,
    });
    expect(p).toEqual({ status: "CLEAR", n: 3, slices: [{ lotId: "a", qty: 1 }, { lotId: "b", qty: 2 }], reasons: [] });
  });

  it("refuses when FIFO would reach a purchase-order lot", () => {
    const p = planClearBucket({
      lots: [lot("po", 1, "2023-01-01", { isAc: false }), lot("a", 1, "2024-01-01")],
      approved: [{ lotId: "a", clear: 1 }],
      alreadyCleared: false,
    });
    expect(p.status).toBe("SKIP");
    expect(p.reasons[0]).toMatch(/non-opening lot po/);
  });

  it("refuses a DS-numbered or order-pinned opening lot", () => {
    expect(planClearBucket({ lots: [lot("a", 1, "2024-01-01", { isDs: true })], approved: [{ lotId: "a", clear: 1 }], alreadyCleared: false }).status).toBe("SKIP");
    expect(planClearBucket({ lots: [lot("a", 1, "2024-01-01", { pinned: true })], approved: [{ lotId: "a", clear: 1 }], alreadyCleared: false }).status).toBe("SKIP");
  });

  it("refuses when an approved lot shrank since the list was made", () => {
    const p = planClearBucket({ lots: [lot("a", 1, "2024-01-01")], approved: [{ lotId: "a", clear: 2 }], alreadyCleared: false });
    expect(p.status).toBe("SKIP");
    expect(p.n).toBe(0);
  });

  it("refuses when FIFO would take a kept opening lot instead of the approved one", () => {
    const p = planClearBucket({
      lots: [lot("kept", 1, "2023-06-01"), lot("a", 1, "2024-01-01")],
      approved: [{ lotId: "a", clear: 1 }],
      alreadyCleared: false,
    });
    expect(p.status).toBe("SKIP");
    expect(p.reasons[0]).toMatch(/lot kept, approved 0/);
  });

  it("refuses when FIFO would take more from an approved lot than approved", () => {
    const p = planClearBucket({
      lots: [lot("a", 3, "2023-06-01"), lot("b", 1, "2024-01-01")],
      approved: [{ lotId: "a", clear: 1 }, { lotId: "b", clear: 1 }],
      alreadyCleared: false,
    });
    expect(p.status).toBe("SKIP");
  });

  it("plans nothing on a re-run", () => {
    expect(planClearBucket({ lots: [lot("a", 1, "2024-01-01")], approved: [{ lotId: "a", clear: 1 }], alreadyCleared: true }).status).toBe("NOTHING");
  });
});

describe("fifoSlices", () => {
  it("orders by received_at then id and skips empty lots", () => {
    expect(fifoSlices([lot("z", 1, "2024-01-01"), lot("y", 1, "2024-01-01"), lot("x", 0, "2020-01-01")], 2))
      .toEqual([{ lotId: "y", qty: 1 }, { lotId: "z", qty: 1 }]);
  });
});
