import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { bindingChipOf } from "./bindingKind";
import { SoStockPill } from "../components/SoSourceChips";
import { BindingChipMobile, PairedSoRowsMobile } from "../mobile/source-chips";

afterEach(cleanup);

/* Owner 2026-12-02: dark "PO" = hard binding (own PO); light "Stock" = soft
   binding (pooled stock). One helper, one chip, desktop and phone. */
describe("bindingChipOf", () => {
  it("names the own PO for a hard binding", () => {
    expect(bindingChipOf("po", "HC-PO-0001")).toEqual({ kind: "po", label: "PO", title: "Own PO HC-PO-0001" });
  });
  it("names the batch, or says no batch, for a soft binding", () => {
    expect(bindingChipOf("stock", "HC-PO-0002")?.title).toBe("From stock, batch HC-PO-0002");
    expect(bindingChipOf("stock", null)?.title).toBe("From stock, no batch");
  });
  it("is nothing without a binding", () => {
    expect(bindingChipOf(null, "HC-PO-0003")).toBeNull();
    expect(bindingChipOf(undefined, null)).toBeNull();
  });
});

describe("desktop: SoStockPill (SO list, SO detail, DO picker)", () => {
  it("shows the PO chip beside READY", () => {
    render(<SoStockPill line={{ stock_status: "READY", binding_kind: "po", binding_ref: "HC-PO-0001" }} />);
    expect(screen.getByText("READY")).toBeTruthy();
    expect(screen.getByTitle("Own PO HC-PO-0001").textContent).toBe("PO");
  });
  it("shows the Stock chip beside PARTIAL", () => {
    render(<SoStockPill line={{ stock_status: "PARTIAL", binding_kind: "stock", binding_ref: null }} />);
    expect(screen.getByTitle("From stock, no batch").textContent).toBe("Stock");
  });
  it("shows no chip on a PENDING line", () => {
    render(<SoStockPill line={{ stock_status: "PENDING", binding_kind: "stock", binding_ref: null }} />);
    expect(screen.queryByText("Stock")).toBeNull();
  });
});

describe("mobile: the phone chip", () => {
  it("renders the Stock chip with its batch", () => {
    render(<BindingChipMobile kind="stock" bindingRef="HC-PO-0009" />);
    expect(screen.getByTitle("From stock, batch HC-PO-0009").textContent).toBe("Stock");
  });
  it("marks a PO's Assigned SO as PO or Stock on the phone PO screen", () => {
    render(<PairedSoRowsMobile
      assigned={[
        { soDocNo: "HC-SO-0001", deliveryDate: null, locked: true, source: "reserved", bindingKind: "po" },
        { soDocNo: "HC-SO-0002", deliveryDate: null, locked: true, source: "reserved", bindingKind: "stock" },
      ]}
      delivered={[]}
    />);
    expect(screen.getByText("PO").getAttribute("data-binding-kind")).toBe("po");
    expect(screen.getByText("Stock").getAttribute("data-binding-kind")).toBe("stock");
  });
});
