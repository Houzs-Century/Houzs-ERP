import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { todayMyt } from "../vendor/scm/lib/dates";

let orders: Record<string, unknown>[] = [];
const stop = (soNote: string | null) => ({
  so_doc_no: "SO-1", row_type: "so", delivery_state: "PENDING_DELIVERY", debtor_name: "Cust A", so_note: soNote,
  effective_delivery_date: todayMyt(), customer_delivery_date: todayMyt(), crew: { driver: "Khalid", helper: null, lorry: null },
  delivery_orders: [{ id: "do-1", do_number: "DO-1", status: "LOADED" }],
});

vi.mock("../vendor/scm/lib/authed-fetch", () => ({
  authedFetch: vi.fn((url: string) =>
    String(url).includes("/delivery-planning")
      ? Promise.resolve({ orders, counts: {}, regions: [] })
      : Promise.resolve([]),
  ),
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, name: "Test", position_capabilities: [] }, can: () => true, pageAccess: { areas: {}, level: null } }),
}));

import { MobileDeliveryPlanning } from "./MobileDeliveryPlanning";
import { ConfirmProvider } from "../vendor/scm/components/ConfirmDialog";
import { NotifyProvider } from "../vendor/scm/components/NotifyDialog";
import { ToastProvider } from "../hooks/useToast";

const mount = (showSoNote: boolean) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ToastProvider><MemoryRouter><NotifyProvider><ConfirmProvider>
      <MobileDeliveryPlanning onPostage={null} showSoNote={showSoNote} onBack={() => {}} completedDoNumber={null} />
    </ConfirmProvider></NotifyProvider></MemoryRouter></ToastProvider>
  </QueryClientProvider>,
);

const openDetail = async (showSoNote: boolean, note: string | null) => {
  orders = [stop(note)];
  mount(showSoNote);
  fireEvent.click(await screen.findByText("Cust A"));
  await screen.findByText("Sales Order");
};

afterEach(cleanup);

describe("SO Note in the phone order detail (owner 2026-12-22: office only)", () => {
  it("the office entry shows the note, and a dash when blank", async () => {
    await openDetail(true, "Use the service lift");
    expect(screen.getByText("SO Note").closest(".row")?.textContent).toBe("SO NoteUse the service lift");
    cleanup();
    await openDetail(true, null);
    expect(screen.getByText("SO Note").closest(".row")?.textContent).toBe("SO Note—");
  });

  it("the driver entry never shows it", async () => {
    await openDetail(false, "Use the service lift");
    expect(screen.queryByText("SO Note")).toBeNull();
    expect(screen.queryByText("Use the service lift")).toBeNull();
  });
});

describe("the way into Postage Planning", () => {
  it("is on the office entry only", async () => {
    orders = [];
    const onPostage = vi.fn();
    const at = (open: (() => void) | null) => render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider><MemoryRouter><NotifyProvider><ConfirmProvider>
          <MobileDeliveryPlanning onPostage={open} showSoNote={open !== null} onBack={() => {}} completedDoNumber={null} />
        </ConfirmProvider></NotifyProvider></MemoryRouter></ToastProvider>
      </QueryClientProvider>,
    );
    at(onPostage);
    fireEvent.click(await screen.findByRole("button", { name: "Postage Planning" }));
    expect(onPostage).toHaveBeenCalledOnce();
    cleanup();
    at(null);
    await screen.findByText("No stops on today's run.");
    expect(screen.queryByText("Postage Planning")).toBeNull();
  });
});
