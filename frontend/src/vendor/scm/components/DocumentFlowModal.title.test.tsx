import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DocumentFlowModal } from "./DocumentFlowModal";

/* Owner 2026-12-05: the map on 2990-PCO-2610-001 was titled
   "PC Order 3b57103d-..." — the header printed the anchor uuid. */

const PCO_ID = "3b57103d-e88e-48ef-ada4-17d9047ab697";
const flow = {
  nodes: [
    { key: `pco:${PCO_ID}`, type: "pco", id: PCO_ID, label: "2990-PCO-2610-001", status: "RECEIVED", isAnchor: true },
    { key: "pcr:r-1", type: "pcr", id: "r-1", label: "2990-PCR-2611-004", status: "POSTED", isAnchor: false },
  ],
  edges: [{ from: `pco:${PCO_ID}`, to: "pcr:r-1", kind: "full", linkage: "chain" }],
  poAmendments: [],
};
vi.mock("../lib/flow-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/flow-queries")>()),
  useDocumentFlow: () => ({ data: flow, isLoading: false, isError: false }),
  usePoSoCoverage: () => ({ data: undefined }),
}));

describe("Relationship Map header", () => {
  it("names a consignment anchor by its document number, never its uuid", () => {
    render(<MemoryRouter><DocumentFlowModal type="pco" id={PCO_ID} open onClose={() => {}} /></MemoryRouter>);
    expect(screen.getByText("PC Order 2990-PCO-2610-001")).toBeTruthy();
    expect(screen.queryByText(new RegExp(PCO_ID))).toBeNull();
    expect(screen.getByText("2990-PCR-2611-004")).toBeTruthy();
  });
});
