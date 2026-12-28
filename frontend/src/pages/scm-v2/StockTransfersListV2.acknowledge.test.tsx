import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authedFetch = vi.fn();
let caps: string[] = [];

vi.mock("../../vendor/scm/lib/authed-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../vendor/scm/lib/authed-fetch")>()),
  authedFetch: (...a: unknown[]) => authedFetch(...a),
}));
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 88, permissions: [], position_capabilities: caps }, can: () => true, pageAccess: () => "full" }),
}));
vi.mock("../../hooks/useStaffLookup", () => ({ useStaffLookup: () => ({ actorNameOf: () => "Test Staff" }) }));

import { ToastProvider } from "../../hooks/useToast";
import { ConfirmProvider } from "../../vendor/scm/components/ConfirmDialog";
import { StockTransfersListV2 } from "./StockTransfersListV2";

const ACK = "scm.transfer.acknowledge";
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, transfer_no: `TEST-ST-${id}`, status: "POSTED",
  from_warehouse_id: "w-a", to_warehouse_id: "w-b", transfer_date: "2026-12-22",
  notes: null, posted_at: "2026-12-22T02:00:00Z", cancelled_at: null, created_at: "2026-12-22T02:00:00Z", created_by: null,
  ack_required: true, acknowledged_at: null, acknowledged_by_name: null, line_count: 2,
  from_warehouse: { id: "w-a", code: "ALPHA", name: "Alpha" }, to_warehouse: { id: "w-b", code: "BETA", name: "Beta" },
  ...over,
});
const LINES = [
  { id: "l1", stock_transfer_id: "1", item_code: "XAMMAR-2A(RHF)", product_name: "XAMMAR 2A RHF", variant_key: "fabriccode=brownie-01|seatheight=28", qty: 3, notes: "left arm wrapped", rack_label: "A1.1" },
  { id: "l2", stock_transfer_id: "1", item_code: "PILLOW", product_name: null, variant_key: "", qty: 1, notes: null, rack_label: null },
];

let transfers: Array<Record<string, unknown>> = [];
const acknowledged = () => authedFetch.mock.calls.filter(([p]) => String(p).endsWith("/acknowledge")).map(([p]) => p);
let detail: () => Promise<unknown>;

beforeEach(() => {
  caps = [ACK];
  transfers = [row("1"), row("2")];
  detail = () => Promise.resolve({ transfer: transfers[0], lines: LINES });
  authedFetch.mockReset();
  authedFetch.mockImplementation((path: string) => {
    if (path === "/stock-transfers") return Promise.resolve({ transfers });
    const m = path.match(/^\/stock-transfers\/(\w+)\/acknowledge$/);
    if (m) {
      transfers = transfers.map((t) => (t.id === m[1] ? { ...t, acknowledged_at: "2026-12-28T02:00:00Z", acknowledged_by_name: "Test Receiver" } : t));
      return Promise.resolve({ transfer: transfers.find((t) => t.id === m[1]) });
    }
    return detail();
  });
});
afterEach(cleanup);

const renderAt = (url: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ToastProvider>
      <ConfirmProvider>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/scm/stock-transfers" element={<StockTransfersListV2 />} />
            <Route path="/scm/stock-transfers/:id" element={<p>Transfer page</p>} />
          </Routes>
        </MemoryRouter>
      </ConfirmProvider>
    </ToastProvider>
  </QueryClientProvider>,
);
const table = async () => within(await screen.findByRole("table"));

describe("Stock Transfers list: acknowledge without opening the transfer", () => {
  it("one press on the row acknowledges that transfer, and it leaves To acknowledge", async () => {
    renderAt("/scm/stock-transfers?status=awaiting");
    const t = await table();
    fireEvent.click(await t.findByRole("button", { name: "Acknowledge TEST-ST-1" }));
    await waitFor(() => expect(t.queryByText("TEST-ST-1")).toBeNull());
    expect(acknowledged()).toEqual(["/stock-transfers/1/acknowledge"]);
    expect(t.getByRole("button", { name: "Acknowledge TEST-ST-2" })).toBeTruthy();
    expect(screen.queryByText("Transfer page")).toBeNull();
  });

  it("a double-click acknowledges one transfer, not the one that moves up under the pointer", async () => {
    renderAt("/scm/stock-transfers?status=awaiting");
    const t = await table();
    fireEvent.click(await t.findByRole("button", { name: "Acknowledge TEST-ST-1" }), { detail: 1 });
    await waitFor(() => expect(t.queryByText("TEST-ST-1")).toBeNull());
    fireEvent.click(t.getByRole("button", { name: "Acknowledge TEST-ST-2" }), { detail: 2 });
    expect(acknowledged()).toEqual(["/stock-transfers/1/acknowledge"]);
  });

  it("shows the state and no button to a user without the capability", async () => {
    caps = ["scm.grn.post"];
    renderAt("/scm/stock-transfers");
    const t = await table();
    expect((await t.findAllByText("To acknowledge")).length).toBe(2);
    expect(t.queryByRole("button", { name: /^Acknowledge/ })).toBeNull();
  });

  it("offers nothing on an acknowledged, a cancelled or an older transfer", async () => {
    transfers = [
      row("1", { acknowledged_at: "2026-12-23T02:00:00Z", acknowledged_by_name: "Test Receiver" }),
      row("2", { status: "CANCELLED" }),
      row("3", { ack_required: false }),
    ];
    renderAt("/scm/stock-transfers");
    const t = await table();
    expect(await t.findByText(/Test Receiver/)).toBeTruthy();
    expect(t.queryByRole("button", { name: /^Acknowledge/ })).toBeNull();
  });
});

describe("Stock Transfers list: the row opens in place", () => {
  it("reads the items only when opened, and shows what moves without a money figure", async () => {
    renderAt("/scm/stock-transfers");
    const t = await table();
    const [first] = await t.findAllByRole("button", { name: "Expand row" });
    expect(authedFetch.mock.calls.map(([p]) => p)).toEqual(["/stock-transfers"]);
    fireEvent.click(first!);
    expect(await t.findByText("XAMMAR-2A(RHF)")).toBeTruthy();
    expect(t.getByText('Fabric BROWNIE-01 · Seat height 28"')).toBeTruthy();
    expect(t.getByText("left arm wrapped")).toBeTruthy();
    expect(t.getByText("A1.1")).toBeTruthy();
    expect(t.getByText("No rack")).toBeTruthy();
    expect(screen.queryByText(/RM|Amount/)).toBeNull();
    expect(screen.queryByText("Transfer page")).toBeNull();
  });

  it("says why when the items cannot be read", async () => {
    detail = () => Promise.reject(Object.assign(new Error("This transfer was not found."), { status: 404 }));
    renderAt("/scm/stock-transfers");
    const t = await table();
    fireEvent.click((await t.findAllByRole("button", { name: "Expand row" }))[0]!);
    expect((await t.findByRole("alert")).textContent).toBe("This transfer was not found.");
  });

  it("does both on a card", async () => {
    transfers = [row("1")];
    renderAt("/scm/stock-transfers?view=cards");
    fireEvent.click((await screen.findAllByRole("button", { name: "Show items of TEST-ST-1" }))[0]!);
    expect(await screen.findByText("XAMMAR 2A RHF")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Acknowledge TEST-ST-1" })[0]!);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Acknowledge TEST-ST-1" })).toBeNull());
    expect(acknowledged()).toEqual(["/stock-transfers/1/acknowledge"]);
    expect(screen.queryByText("Transfer page")).toBeNull();
  });
});
