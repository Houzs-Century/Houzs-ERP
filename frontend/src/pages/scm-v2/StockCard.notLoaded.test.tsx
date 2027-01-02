import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock("../../vendor/scm/lib/authed-fetch", async (orig) => ({ ...(await orig<object>()), authedFetch }));

import { StockCard } from "./StockCard";

type Part = "breakdown" | "movements" | "lots";
const AT = "2026-12-31T02:00:00Z";
const LOADED: Record<Part, unknown> = {
  breakdown: { balances: [{ item_code: "ZZTEST-BED", product_name: "ZZTEST Bed", warehouse_id: "w1", warehouse_code: "ZZTEST KL", warehouse_name: "ZZTEST KL", qty: 8, value_sen: 400_000, last_movement_at: AT }] },
  movements: { movements: [{ id: "m1", movement_type: "IN", warehouse_id: "w1", item_code: "ZZTEST-BED", product_name: "ZZTEST Bed", qty: 8, unit_cost_sen: 50_000, source_doc_type: "GRN", source_doc_id: null, source_doc_no: "ZZGRN-1", reason_code: null, notes: null, performed_by: null, created_at: AT }] },
  lots: { lots: [{ id: "x1", warehouse_id: "w1", warehouse_code: "ZZTEST KL", item_code: "ZZTEST-BED", product_name: "ZZTEST Bed", qty_received: 8, qty_remaining: 8, unit_cost_sen: 50_000, remaining_value_sen: 400_000, received_at: AT, source_doc_type: "GRN", source_doc_no: "ZZGRN-1" }] },
};
const NOTHING: Record<Part, unknown> = { breakdown: { balances: [] }, movements: { movements: [] }, lots: { lots: [] } };
const SAYS_NONE = [/No warehouse balances/, /No movements/, /No activity yet/, /No open lots/, /RM 0\.00/, /\(0/];
const refused = () => Promise.reject(new Error("ZZTEST could not load"));
let answer: Record<Part, () => Promise<unknown>>;

beforeEach(() => {
  answer = { breakdown: () => Promise.resolve(LOADED.breakdown), movements: () => Promise.resolve(LOADED.movements), lots: () => Promise.resolve(LOADED.lots) };
  authedFetch.mockReset();
  authedFetch.mockImplementation((path: string) => {
    const part = (["breakdown", "movements", "lots"] as const).find((p) => path.startsWith(`/inventory/${p}`));
    if (part) return answer[part]();
    return Promise.resolve({ warehouses: [{ id: "w1", code: "ZZTEST KL", name: "ZZTEST KL", is_active: true }] });
  });
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const open = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })}>
      <MemoryRouter initialEntries={["/scm/inventory/stock-card/ZZTEST-BED"]}>
        <Routes><Route path="/scm/inventory/stock-card/:itemCode" element={<StockCard />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
const tile = (label: string) => screen.getAllByText(label).map((el) => el.parentElement).find((el) => el?.querySelector(".font-display"))?.textContent;
const saysNone = () => SAYS_NONE.filter((words) => screen.queryAllByText(words).length > 0).map(String);

describe("Stock Card when something did not load", () => {
  it("the balances: their two tiles and the table say so, the rest stays", async () => {
    answer.breakdown = refused;
    open();
    expect(await screen.findByText("Couldn't load this list.")).toBeTruthy();
    expect(tile("Current Qty")).toBe("Current Qty—Couldn't load · Retry");
    expect(tile("Warehouses")).toBe("Warehouses—Couldn't load · Retry");
    await waitFor(() => expect(tile("Owned Value")).toContain("RM 4,000.00"));
    expect(screen.getByText("ZZTEST Bed")).toBeTruthy();
    expect(saysNone()).toEqual([]);
  });

  it("Retry on a tile reads the balances again", async () => {
    answer.breakdown = refused;
    open();
    const retry = (await screen.findAllByText(/Couldn't load ·/))[0];
    answer.breakdown = () => Promise.resolve(LOADED.breakdown);
    fireEvent.click(within(retry).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(tile("Current Qty")).toBe("Current Qty8"));
    expect(tile("Warehouses")).toBe("Warehouses1");
    expect(screen.queryByText("Couldn't load this list.")).toBeNull();
  });

  it("nothing loaded: no tile, table or title claims there is no stock", async () => {
    answer = { breakdown: refused, movements: refused, lots: refused };
    open();
    await waitFor(() => expect(screen.getAllByText("Couldn't load this list.")).toHaveLength(3));
    expect(["Current Qty", "Warehouses", "Last Movement", "Owned Value"].map(tile)).toEqual([
      "Current Qty—Couldn't load · Retry", "Warehouses—Couldn't load · Retry", "Last Movement—Couldn't load · Retry", "Owned Value—Couldn't load · Retry",
    ]);
    expect(saysNone()).toEqual([]);
  });

  it("says the same when there is no connection", async () => {
    onlineManager.setOnline(false);
    open();
    await waitFor(() => expect(screen.getAllByText("Couldn't load this list.")).toHaveLength(3));
    expect(saysNone()).toEqual([]);
  });

  it("claims nothing while it is loading", () => {
    const waiting = () => new Promise(() => {});
    answer = { breakdown: waiting, movements: waiting, lots: waiting };
    open();
    expect(tile("Current Qty")).toBe("Current Qty—");
    expect(tile("Last Movement")).toBe("Last Movement—Loading…");
    expect(saysNone()).toEqual([]);
  });

  it("still says so when there really is no stock and no movement", async () => {
    answer = { breakdown: () => Promise.resolve(NOTHING.breakdown), movements: () => Promise.resolve(NOTHING.movements), lots: () => Promise.resolve(NOTHING.lots) };
    open();
    expect(await screen.findByText("No movements yet for this SKU.")).toBeTruthy();
    expect(await screen.findByText("No warehouse balances for this SKU.")).toBeTruthy();
    expect(tile("Current Qty")).toBe("Current Qty0");
    expect(screen.getByText("Movements (0)")).toBeTruthy();
  });
});
