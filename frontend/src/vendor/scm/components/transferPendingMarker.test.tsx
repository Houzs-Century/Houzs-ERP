import { describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import { TypeChip } from "./DeliveryPlanningBoard";
import { SoStockPill } from "../../../components/SoSourceChips";
import { TransferPendingNoteMobile } from "../../../mobile/source-chips";
import { overlaySoLineCoverage, type CoverageOverlayFields } from "../lib/so-coverage-overlay";
import { transferPendingSentence } from "../lib/transfer-pending";
import type { PlanningOrder } from "../lib/delivery-planning-queries";
import type { SoLineCoverage } from "../lib/sales-order-queries";

const order = (o: Partial<PlanningOrder>): PlanningOrder => o as unknown as PlanningOrder;

describe('"Transfer not received" marker (owner 2026-12-15)', () => {
  test("a board row waiting on a transfer shows the marker and names the transfer", () => {
    render(<TypeChip order={order({ row_type: "so", so_doc_no: "SO-1", transfer_pending: "2990-ST-0000-001" })} />);
    const marker = screen.getByTestId("transfer-pending-marker");
    expect(marker.textContent).toBe("Transfer not received");
    expect(marker.getAttribute("title")).toBe(transferPendingSentence("2990-ST-0000-001"));
  });

  test("a board row with nothing in transit shows no marker", () => {
    render(<TypeChip order={order({ row_type: "so", so_doc_no: "SO-1", transfer_pending: null })} />);
    expect(screen.queryByTestId("transfer-pending-marker")).toBeNull();
  });

  test("an SO line waiting on a transfer shows the note under its stock pill", () => {
    render(<SoStockPill line={{ stock_status: "READY", stock_state: "stock", transfer_pending: "2990-ST-0000-001" }} />);
    expect(screen.getByTestId("transfer-pending-note").getAttribute("title")).toContain("2990-ST-0000-001");
  });

  test("an SO line with nothing in transit shows no note", () => {
    render(<SoStockPill line={{ stock_status: "READY", stock_state: "stock" }} />);
    expect(screen.queryByTestId("transfer-pending-note")).toBeNull();
  });

  test("the phone note renders only with a transfer number", () => {
    const view = render(<TransferPendingNoteMobile transferNo={null} />);
    expect(view.container.textContent).toBe("");
    view.rerender(<TransferPendingNoteMobile transferNo="2990-ST-0000-001" />);
    expect(screen.getByTestId("transfer-pending-note").textContent).toContain("2990-ST-0000-001");
  });

  test("the live coverage overlay carries the field onto the line, and clears it", () => {
    const cov = (transfer_pending: string | null) => [{ id: "a", stock_state: "stock", coverage_po: null, coverage_eta: null, ready_source_pos: [], stock_status_effective: "READY", transfer_pending } as SoLineCoverage];
    const bare: CoverageOverlayFields[] = [{ id: "a" }];
    const marked: CoverageOverlayFields[] = [{ id: "a", transfer_pending: "ST-1" }];
    expect(overlaySoLineCoverage(bare, cov("ST-1"))[0]!.transfer_pending).toBe("ST-1");
    expect(overlaySoLineCoverage(marked, cov(null))[0]!.transfer_pending).toBeNull();
  });
});
