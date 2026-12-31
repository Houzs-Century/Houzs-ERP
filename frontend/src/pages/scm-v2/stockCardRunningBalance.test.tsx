import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { movements, breakdown } = vi.hoisted(() => ({ movements: vi.fn(), breakdown: vi.fn() }));
const q = (data: unknown) => ({ data, isLoading: false, error: null });

vi.mock("../../vendor/scm/lib/inventory-queries", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useInventoryLots: () => q([]),
  useInventoryReservations: () => q([]),
  useInventoryMovements: movements,
  useInventoryProductBreakdown: breakdown,
  useWarehouses: () => q([{ id: "kl", code: "KL WAREHOUSE", name: "KL WAREHOUSE" }, { id: "pg", code: "PG WAREHOUSE", name: "PG WAREHOUSE" }]),
}));

import { MobileStockCard } from "../../mobile/MobileStockCard";
import { StockCard } from "./StockCard";

const out = (id: string, qty: number) => ({
  id, movement_type: "OUT", warehouse_id: "kl", item_code: "PILLOW", product_name: "Pillow", qty,
  source_doc_type: "DO", source_doc_id: null, source_doc_no: id, reason_code: null, notes: null,
  performed_by: null, created_at: "2026-12-29T08:00:00Z",
});
const at = (warehouse_id: string, qty: number) => ({ item_code: "PILLOW", warehouse_id, qty, last_movement_at: "2026-12-29T08:00:00Z", product_name: "Pillow" });
const NEWEST = [out("HC-DO-0257", 2), out("HC-DO-0256", 1)];

const desktop = () => render(
  <MemoryRouter initialEntries={["/scm/inventory/stock-card/PILLOW"]}>
    <Routes><Route path="/scm/inventory/stock-card/:itemCode" element={<StockCard />} /></Routes>
  </MemoryRouter>,
);
const phone = () => render(
  <MemoryRouter><MobileStockCard itemCode="PILLOW" productName="Pillow" canTransfer={false} onBack={() => {}} onNewTransfer={() => {}} /></MemoryRouter>,
);

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe.each([["desktop", desktop], ["phone", phone]])("Stock Card running balance, %s", (_name, mount) => {
  it("shows the stock left after each movement, not a count from 0", () => {
    movements.mockReturnValue(q(NEWEST));
    breakdown.mockReturnValue(q({ balances: [at("kl", 321), at("pg", 317)] }));
    mount();
    expect(screen.getAllByText("638").length).toBeGreaterThan(0);
    expect(screen.getByText("640")).toBeTruthy();
    expect(screen.queryByText("-3")).toBeNull();
  });

  it("shows no balance when the stock on hand did not load", () => {
    movements.mockReturnValue(q(NEWEST));
    breakdown.mockReturnValue({ data: undefined, isLoading: false, error: new Error("offline") });
    mount();
    expect(screen.queryByText("-3")).toBeNull();
    expect(screen.queryByText("640")).toBeNull();
  });
});

it("the phone counts from the chosen warehouse only", () => {
  movements.mockReturnValue(q(NEWEST));
  breakdown.mockReturnValue(q({ balances: [at("kl", 321), at("pg", 317)] }));
  phone();
  fireEvent.click(screen.getByRole("button", { name: "KL WAREHOUSE" }));
  expect(screen.getByText("321")).toBeTruthy();
  expect(screen.getByText("323")).toBeTruthy();
});
