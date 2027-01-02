import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock("../vendor/scm/lib/authed-fetch", async (orig) => ({ ...(await orig<object>()), authedFetch }));

import { UnloadedNotice } from "../components/UnloadedNotice";
import { MobileStockCard } from "./MobileStockCard";

const AT = "2026-12-31T02:00:00Z";
const LOTS = { reservations: [{ id: "x1", warehouse_id: "w1", warehouse_code: "ZZTEST KL", warehouse_name: "ZZTEST KL", item_code: "ZZTEST-BED", product_name: "ZZTEST Bed", variant_key: "", batch_no: null, qty_remaining: 8, unit_cost_sen: 50_000, received_at: AT, source_doc_type: "GRN", source_doc_no: "ZZGRN-1", status: "FREE", reserved_by: [], reserved_since: null, assigned_qty: 2, free_qty: 6, mrp_assigned_to: [] }] };
const MOVES = { movements: [{ id: "m1", movement_type: "IN", warehouse_id: "w1", item_code: "ZZTEST-BED", product_name: "ZZTEST Bed", qty: 8, unit_cost_sen: 50_000, source_doc_type: "GRN", source_doc_id: null, source_doc_no: "ZZGRN-9", reason_code: null, notes: null, performed_by: null, created_at: AT }] };
const SAYS_NONE = [/0\s*units/, /0 assigned/, /RM\s*0\.00/, /No open lots/, /No movements/];
const refused = () => Promise.reject(new Error("ZZTEST could not load"));
const waiting = () => new Promise(() => {});
let lots: (path: string) => Promise<unknown>;
let moves: () => Promise<unknown>;
let client: QueryClient;

beforeEach(() => {
  lots = () => Promise.resolve(LOTS);
  moves = () => Promise.resolve(MOVES);
  authedFetch.mockReset();
  authedFetch.mockImplementation((path: string) => {
    if (path.startsWith("/inventory/reservations")) return lots(path);
    if (path.startsWith("/inventory/movements")) return moves();
    if (path.startsWith("/inventory/breakdown")) return Promise.resolve({ balances: [] });
    return Promise.resolve({ warehouses: [{ id: "w1", code: "ZZTEST KL", name: "ZZTEST KL", is_active: true }] });
  });
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const open = () => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <UnloadedNotice placement="phone" />
      <MobileStockCard itemCode="ZZTEST-BED" productName="ZZTEST Bed" canTransfer onBack={() => {}} onNewTransfer={() => {}} />
    </QueryClientProvider>,
  );
};
const top = () => screen.getByText(/^On hand \(owned\)/).parentElement?.textContent;
const saysNone = () => SAYS_NONE.filter((words) => words.test(document.body.textContent)).map(String);
const TOP = "On hand (owned) · all warehouses";
const LOTS_FAILED = "Stock did not load";
const LOADED = `${TOP}8 units2 assigned · 6 freeOwned value · RM4,000.00`;

describe("the phone Stock Card when something did not load", () => {
  it("the lots: the top says so, and the movements stay", async () => {
    lots = refused;
    open();
    expect(await screen.findByText(LOTS_FAILED)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("The quantity is not known. It is not zero.");
    expect(await screen.findByText("ZZGRN-9")).toBeTruthy();
    expect(screen.queryByText(/^On hand \(owned\)/)).toBeNull();
    expect(saysNone()).toEqual([]);
  });

  it("Try again reads the lots again and shows the stock", async () => {
    lots = refused;
    open();
    await screen.findByText(LOTS_FAILED);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1));
    const retry = screen.getByRole("button", { name: "Try again" });
    lots = () => Promise.resolve(LOTS);
    fireEvent.click(retry);
    await waitFor(() => expect(top()).toBe(LOADED));
    expect(screen.queryByText(LOTS_FAILED)).toBeNull();
  });

  it("the movements: it says so with Retry, and the stock stays", async () => {
    moves = refused;
    open();
    expect(await screen.findByText("Couldn't load the movements.")).toBeTruthy();
    await waitFor(() => expect(top()).toBe(LOADED));
    moves = () => Promise.resolve(MOVES);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("ZZGRN-9")).toBeTruthy();
  });

  it("says it once, with one button, when there is no connection", async () => {
    onlineManager.setOnline(false);
    open();
    expect(await screen.findByText(LOTS_FAILED)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    expect(screen.getAllByRole("button", { name: /Retry|Try again|Trying again/ })).toHaveLength(1);
    expect(screen.queryByText(/Couldn't load/)).toBeNull();
    expect(screen.queryByText(/^On hand \(owned\)/)).toBeNull();
    expect(saysNone()).toEqual([]);
  });

  it("claims nothing while it is loading, also after another warehouse is chosen", async () => {
    lots = (path) => (path.includes("warehouseId") ? waiting() : Promise.resolve(LOTS));
    open();
    expect(top()).toBe(`${TOP}—Loading…Owned value · —`);
    expect(saysNone()).toEqual([]);
    fireEvent.click(await screen.findByRole("button", { name: "ZZTEST KL" }));
    expect(top()).toBe("On hand (owned) · ZZTEST KL—Loading…Owned value · —");
    expect(saysNone()).toEqual([]);
  });

  it("keeps the stock it has when a later refresh fails, under the yellow bar", async () => {
    open();
    await waitFor(() => expect(top()).toBe(LOADED));
    lots = refused;
    void client.refetchQueries({ queryKey: ["inventory", "reservations"] });
    expect(await screen.findByText(/Some information could not be loaded/)).toBeTruthy();
    expect(top()).toBe(LOADED);
    expect(screen.getByText(/ZZGRN-1 ·/)).toBeTruthy();
  });

  it("still says so when there really is no stock and no movement", async () => {
    lots = () => Promise.resolve({ reservations: [] });
    moves = () => Promise.resolve({ movements: [] });
    open();
    expect(await screen.findByText("No open lots for this SKU.")).toBeTruthy();
    expect(await screen.findByText("No movements yet.")).toBeTruthy();
    expect(top()).toBe(`${TOP}0 units0 assigned · 0 freeOwned value · RM0.00`);
  });
});
