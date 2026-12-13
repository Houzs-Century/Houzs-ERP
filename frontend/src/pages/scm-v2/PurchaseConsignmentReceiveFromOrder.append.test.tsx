import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { pcOrderLines, receiveDetail, appendMutate } = vi.hoisted(() => ({
  pcOrderLines: vi.fn(),
  receiveDetail: vi.fn(),
  appendMutate: vi.fn(),
}));

vi.mock("../../vendor/scm/lib/purchase-consignment-receive-queries", () => ({
  useOutstandingPcOrderLines: pcOrderLines,
  usePurchaseConsignmentReceiveDetail: receiveDetail,
  useAppendPcoLinesToReceive: () => ({ mutateAsync: appendMutate, isPending: false }),
}));

import { PurchaseConsignmentReceiveFromOrder } from "./PurchaseConsignmentReceiveFromOrder";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const line = (over: Record<string, unknown>) => ({
  orderItemId: "oi-1",
  purchaseConsignmentOrderId: "pco-1",
  pcNumber: "2990-PCO-2612-001",
  supplierId: "sup-1",
  supplierName: "SUPPLIER ONE",
  materialKind: "mfg_product",
  itemCode: "SOFA-A",
  materialName: "SOFA A",
  supplierSku: null,
  itemGroup: "sofa",
  description: null,
  uom: "UNIT",
  ordered: 5, received: 2, outstanding: 3,
  unitPriceSen: 10000,
  variants: null,
  ...over,
});

const mount = () => {
  pcOrderLines.mockReturnValue({
    data: [
      line({}),
      line({ orderItemId: "oi-2", pcNumber: "2990-PCO-2612-002", purchaseConsignmentOrderId: "pco-2", supplierId: "sup-2", supplierName: "SUPPLIER TWO", itemCode: "BED-B", materialName: "BED B" }),
    ],
    isLoading: false, isError: false,
  });
  receiveDetail.mockReturnValue({
    data: { grn: { id: "pcr-1", receive_number: "2990-PCR-2612-006", supplier_id: "sup-1", supplier: { name: "SUPPLIER ONE" } }, items: [] },
    isLoading: false, isError: false,
  });
  render(
    <MemoryRouter initialEntries={["/scm/purchase-consignment-receives/from-pc-order?appendToPcr=pcr-1"]}>
      <Routes>
        <Route path="/scm/purchase-consignment-receives/from-pc-order" element={<PurchaseConsignmentReceiveFromOrder />} />
        <Route path="/scm/purchase-consignment-receives/:id" element={<div>DETAIL PAGE</div>} />
      </Routes>
    </MemoryRouter>,
  );
};

describe("PC Receive edit mode: From Purchase Consignment Order picker", () => {
  it("lists only the receive's supplier and names the receive being appended to", () => {
    mount();
    expect(receiveDetail).toHaveBeenCalledWith("pcr-1");
    expect(screen.getByText("Add PC Order lines to 2990-PCR-2612-006")).toBeTruthy();
    expect(screen.getByText("SOFA-A")).toBeTruthy();
    expect(screen.queryByText("BED-B")).toBeNull();
  });

  it("caps the qty at the outstanding balance and sends only line id + qty, then returns to the receive", async () => {
    appendMutate.mockResolvedValue({ added: 1 });
    mount();
    fireEvent.click(screen.getByLabelText("Pick SOFA-A"));
    const qty = screen.getByPlaceholderText("3") as HTMLInputElement;
    fireEvent.change(qty, { target: { value: "9" } });
    expect(qty.value).toBe("3");
    fireEvent.change(qty, { target: { value: "2" } });
    fireEvent.click(screen.getByText("Add 1 line to Receive"));
    await waitFor(() => expect(appendMutate).toHaveBeenCalledWith({ receiveId: "pcr-1", lines: [{ pcOrderItemId: "oi-1", qty: 2 }] }));
    expect(await screen.findByText("DETAIL PAGE")).toBeTruthy();
  });

  it("shows the server refusal and stays on the picker", async () => {
    appendMutate.mockRejectedValue(new Error("SOFA-A: only 1 left to receive on this PC Order line, 3 asked."));
    mount();
    fireEvent.click(screen.getByLabelText("Pick SOFA-A"));
    fireEvent.click(screen.getByText("Add 1 line to Receive"));
    expect(await screen.findByText(/only 1 left to receive/)).toBeTruthy();
    expect(screen.queryByText("DETAIL PAGE")).toBeNull();
  });
});
