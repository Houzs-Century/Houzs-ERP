import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { todayMyt } from "../vendor/scm/lib/dates";
import { AddressNotConfirmedError } from "../vendor/scm/lib/address-check";

const order = {
  so_doc_no: "SO-1", row_type: "dp", delivery_state: "PENDING_DELIVERY", debtor_name: "Cust A", so_note: null,
  effective_delivery_date: todayMyt(), customer_delivery_date: todayMyt(), crew: { driver: "Khalid", helper: null, lorry: null },
  delivery_orders: [],
};

vi.mock("../vendor/scm/lib/authed-fetch", () => ({
  authedFetch: vi.fn((url: string) => {
    if (url.startsWith("/delivery-orders-mfg/deliverable-so-lines")) return Promise.resolve({ lines: [{ soItemId: "l1", docNo: "SO-1", remaining: 1, itemCode: "BED", notReady: null }] });
    if (url.startsWith("/delivery-orders-mfg/from-sos")) {
      return Promise.reject(new AddressNotConfirmedError({ docNo: "SO-1", address: "", postcode: "", city: "", postcodes: [], oldCity: null, companyId: null }));
    }
    return Promise.resolve(url.includes("/delivery-planning") ? { orders: [order], counts: {}, regions: [] } : []);
  }),
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, name: "Test", position_capabilities: [], permissions: ["*"] }, can: () => true, pageAccess: () => "full" }),
}));

import { MobileDeliveryPlanning } from "./MobileDeliveryPlanning";
import { ConfirmProvider } from "../vendor/scm/components/ConfirmDialog";
import { NotifyProvider } from "../vendor/scm/components/NotifyDialog";
import { ToastProvider } from "../hooks/useToast";

afterEach(cleanup);

it("Edit address on a phone Delivery Planning convert opens the Sales Order", async () => {
  const onOpen = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider><MemoryRouter><NotifyProvider><ConfirmProvider>
        <MobileDeliveryPlanning onPostage={null} showSoNote onBack={() => {}} completedDoNumber={null} onOpen={onOpen} />
      </ConfirmProvider></NotifyProvider></MemoryRouter></ToastProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText("Cust A"));
  fireEvent.click(await screen.findByRole("button", { name: /delivery order/i }));
  fireEvent.click(await screen.findByRole("button", { name: "Create DO" }));
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith("SO-1"));
});
