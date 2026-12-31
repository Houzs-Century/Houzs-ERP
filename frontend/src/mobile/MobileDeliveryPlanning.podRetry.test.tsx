import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { todayMyt } from "../vendor/scm/lib/dates";

let doNumber: string | null = null;
let boardReads = 0;
const order = () => ({
  so_doc_no: "SO-1", row_type: "so", delivery_state: "PENDING_DELIVERY", debtor_name: "Cust A", company_code: "HC",
  effective_delivery_date: todayMyt(), customer_delivery_date: todayMyt(), crew: { driver: "Khalid", helper: null, lorry: null },
  departure_at: `${todayMyt()}T02:00:00Z`, arrival_at: `${todayMyt()}T03:00:00Z`,
  delivery_orders: [{ id: "do-1", do_number: doNumber, status: "IN_TRANSIT" }],
});

vi.mock("../vendor/scm/lib/authed-fetch", () => ({
  authedFetch: vi.fn((url: string) => {
    if (url.startsWith("/delivery-planning/do/")) return Promise.resolve({ deliveryOrder: { id: "do-1", status: "IN_TRANSIT" } });
    if (!url.startsWith("/delivery-planning?band=")) return Promise.resolve([]);
    const first = url.startsWith("/delivery-planning?band=1");
    if (first) boardReads += 1;
    return Promise.resolve({ orders: first ? [order()] : [], counts: {}, regions: [], band: { band: 1, page: 0, page_count: 1 } });
  }),
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, name: "Test", position_capabilities: [], permissions: ["*"] }, can: () => true, pageAccess: () => "full" }),
}));

import { MobileDeliveryPlanning } from "./MobileDeliveryPlanning";
import { ConfirmProvider } from "../vendor/scm/components/ConfirmDialog";
import { NotifyProvider } from "../vendor/scm/components/NotifyDialog";
import { ToastProvider } from "../hooks/useToast";

const TITLE = "Can't open Proof of Delivery";
const onPod = vi.fn();

beforeEach(() => {
  doNumber = null;
  boardReads = 0;
  onPod.mockReset();
});
afterEach(cleanup);

async function pressComplete() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider><MemoryRouter><NotifyProvider><ConfirmProvider>
        <MobileDeliveryPlanning showSoNote onBack={() => {}} completedDoNumber={null} onPostage={null} onPod={onPod} />
      </ConfirmProvider></NotifyProvider></MemoryRouter></ToastProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText("Cust A"));
  fireEvent.click(await screen.findByRole("button", { name: "Take POD photo — complete" }));
}

it("Retry reads the stop again and opens Proof of Delivery once its number is there", async () => {
  await pressComplete();
  expect((await screen.findByRole("dialog")).textContent).toContain("This stop's delivery order number did not load.");
  expect(boardReads).toBe(1);
  doNumber = "DO-1";
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(onPod).toHaveBeenCalledWith("DO-1", "HC"));
  expect(boardReads).toBe(2);
  expect(screen.queryByText(TITLE)).toBeNull();
});

it("asks again when the number is still missing, and Cancel leaves the stop as it was", async () => {
  await pressComplete();
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(boardReads).toBe(2));
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull());
  expect(onPod).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Take POD photo — complete" })).toBeTruthy();
});

it("does not open Proof of Delivery after the driver has gone back to the list", async () => {
  await pressComplete();
  const retry = await screen.findByRole("button", { name: "Retry" });
  doNumber = "DO-1";
  fireEvent.click(retry);
  fireEvent.click(screen.getByRole("button", { name: /Last Mile Delivery/ }));
  await waitFor(() => expect(boardReads).toBe(2));
  await screen.findByText("DO-1");
  expect(onPod).not.toHaveBeenCalled();
  expect(screen.queryByText(TITLE)).toBeNull();
});

it("opens Proof of Delivery straight away when the number is there", async () => {
  doNumber = "DO-1";
  await pressComplete();
  await waitFor(() => expect(onPod).toHaveBeenCalledWith("DO-1", "HC"));
  expect(boardReads).toBe(1);
});
