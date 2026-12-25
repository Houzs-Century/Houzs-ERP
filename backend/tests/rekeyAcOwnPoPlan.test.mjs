// The planner behind rekey-ac-own-po.mjs: blank AutoCount opening units go
// back to the order lines whose own PO was received in AutoCount.
import { describe, expect, it } from "vitest";
import { planOwnPoRekey as planRaw } from "../scripts/lib/rekey-ac-own-po-plan.mjs";

const planOwnPoRekey = (a) => planRaw({ found: false, ...a });

const lot = (over = {}) => ({ sourceDocType: "AC_CUTOVER", variantKey: "", batchNo: null, qtyRemaining: 2, ...over });
const line = (lineNo, over = {}) => ({ soItemId: `si-${lineNo}`, lineNo, qty: 1, live: true, delivered: false, ownLotQty: 0,
  poVk: `fabriccode=pc151-01|gap=${lineNo}"`, soVk: "", poStatus: "RECEIVED", ...over });

describe("planOwnPoRekey", () => {
  it("TRION HC-SO-011850: 2 blank units go one to each line, each under its own PO variant", () => {
    const p = planOwnPoRekey({ target: { qty: 2 }, lot: lot(), lines: [line(4), line(5)], lotWanted: 2 });
    expect(p.status).toBe("REKEY");
    expect(p.slices.map((s) => [s.lineNo, s.vk, s.qty])).toEqual([[4, 'fabriccode=pc151-01|gap=4"', 1], [5, 'fabriccode=pc151-01|gap=5"', 1]]);
  });

  it("a line asking 2 takes 1 when only 1 unit is approved (CELENE HC-SO-011850)", () => {
    const p = planOwnPoRekey({ target: { qty: 1 }, lot: lot({ qtyRemaining: 1 }), lines: [line(1, { qty: 2 })], lotWanted: 1 });
    expect(p.slices).toEqual([{ soItemId: "si-1", lineNo: 1, vk: 'fabriccode=pc151-01|gap=1"', qty: 1 }]);
  });

  it("skips a line whose PO variant differs from the order line, and never invents a home", () => {
    const p = planOwnPoRekey({ target: { qty: 1 }, lot: lot(), lines: [line(1, { soVk: "fabriccode=pc151-02" })], lotWanted: 1 });
    expect(p.status).toBe("SKIP");
    expect(p.reasons.join(" ")).toMatch(/PO variant differs/);
  });

  it("skips delivered, dead or not-received lines", () => {
    for (const bad of [{ delivered: true }, { live: false }, { poStatus: "SUBMITTED" }, { poVk: "" }]) {
      expect(planOwnPoRekey({ target: { qty: 1 }, lot: lot(), lines: [line(1, bad)], lotWanted: 1 }).status).toBe("SKIP");
    }
  });

  it("refuses a lot that is not a blank AutoCount opening lot, or too small for every approved target", () => {
    expect(planOwnPoRekey({ target: { qty: 1 }, lot: lot({ sourceDocType: "GRN" }), lines: [line(1)], lotWanted: 1 }).status).toBe("SKIP");
    expect(planOwnPoRekey({ target: { qty: 1 }, lot: lot({ variantKey: "x" }), lines: [line(1)], lotWanted: 1 }).status).toBe("SKIP");
    expect(planOwnPoRekey({ target: { qty: 1 }, lot: lot({ qtyRemaining: 1 }), lines: [line(1)], lotWanted: 2 }).status).toBe("SKIP");
    expect(planOwnPoRekey({ target: { qty: 1 }, lot: null, lines: [line(1)], lotWanted: 1 }).status).toBe("SKIP");
  });

  it("a line that already holds its own PO units takes nothing more", () => {
    const p = planOwnPoRekey({ target: { qty: 1 }, lot: lot(), lines: [line(1, { ownLotQty: 1 })], lotWanted: 1 });
    expect(p.status).toBe("NOTHING");
  });

  it("found stock (HC-SO-010797): no opening lot is taken, the line gets its unit under its PO", () => {
    const p = planRaw({ target: { qty: 1 }, lot: null, lines: [line(2)], lotWanted: 0, found: true });
    expect(p.status).toBe("REKEY");
    expect(p.slices).toEqual([{ soItemId: "si-2", lineNo: 2, vk: 'fabriccode=pc151-01|gap=2"', qty: 1 }]);
    expect(planRaw({ target: { qty: 1 }, lot: null, lines: [line(2, { ownLotQty: 1 })], lotWanted: 0, found: true }).status).toBe("NOTHING");
  });

  it("relabel (HC-SO-011745): a lot with the PO variant but no batch goes to the line; a different variant is refused", () => {
    const vk = 'fabriccode=pc151-01|gap=3"';
    const ok = planOwnPoRekey({ target: { qty: 1, relabel: true }, lot: lot({ sourceDocType: "ADJUSTMENT", variantKey: vk, qtyRemaining: 1 }), lines: [line(3)], lotWanted: 1 });
    expect(ok.status).toBe("REKEY");
    const bad = planOwnPoRekey({ target: { qty: 1, relabel: true }, lot: lot({ variantKey: vk }), lines: [line(4)], lotWanted: 1 });
    expect(bad.status).toBe("SKIP");
    expect(planOwnPoRekey({ target: { qty: 1, relabel: true }, lot: lot({ variantKey: vk, batchNo: "HC-PO-1" }), lines: [line(3)], lotWanted: 1 }).status).toBe("SKIP");
  });
});
