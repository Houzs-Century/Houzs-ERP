import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { lineWhereNow, type PoSoCoverageResp } from "../../vendor/scm/lib/flow-queries";
import { PoLineWhereNowChip, whereNowChips } from "./PoLineWhereNowChip";

afterEach(cleanup);

const cov = (over: Partial<PoSoCoverageResp>): PoSoCoverageResp => ({
  poNumber: "2990-PO-2607-018", poId: "po-18", origins: [], delivered: [], onShelf: [], ...over,
});

describe("PO line with no allocation slices shows where its goods are now", () => {
  it("free in KL SERVICE -> STOCK (KL SERVICE), never the cancelled bought-for SO", () => {
    const where = lineWhereNow(cov({ onShelf: [{ itemCode: "XAMMAR-2A", warehouse: "KL SERVICE", qty: 1 }] }), "XAMMAR-2A");
    render(<PoLineWhereNowChip where={where} lineQty={1} coverage="ready" />);
    expect(screen.getByText("STOCK (KL SERVICE)")).toBeTruthy();
    expect(screen.queryByText(/2990-SO-2607-024/)).toBeNull();
  });

  it("goods shipped on a DO for another SO -> that SO with its units", () => {
    const where = lineWhereNow(cov({
      origins: [{ itemCode: "XAMMAR-2A", storedLink: false, provenance: [], assignments: [
        { soDocNo: "2990-SO-2610-042", deliveryDate: null, locked: true, source: "delivered", qty: 1 },
      ] }],
    }), "XAMMAR-2A");
    expect(whereNowChips(where, 1)).toEqual([
      expect.objectContaining({ label: "2990-SO-2610-042", qty: 1, tone: "held" }),
    ]);
  });

  it("nothing anywhere -> STOCK for the whole line; still loading -> WORKING…", () => {
    expect(whereNowChips(lineWhereNow(cov({}), "X"), 3)).toEqual([expect.objectContaining({ label: "STOCK", qty: 3 })]);
    render(<PoLineWhereNowChip where={lineWhereNow(undefined, "X")} lineQty={3} coverage="loading" />);
    expect(screen.getByText("WORKING…")).toBeTruthy();
  });

  it("a failed coverage read says NOT LOADED, never STOCK", () => {
    render(<PoLineWhereNowChip where={lineWhereNow(undefined, "X")} lineQty={3} coverage="unavailable" />);
    expect(screen.getByText("NOT LOADED")).toBeTruthy();
    expect(screen.queryByText("STOCK")).toBeNull();
  });
});
