import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { todayMyt } from "../vendor/scm/lib/dates";

let orders: Record<string, unknown>[] = [];
const stop = (over: Record<string, unknown>) => ({
  so_doc_no: "SO-1", row_type: "so", delivery_state: "PENDING_DELIVERY", debtor_name: "Cust A",
  effective_delivery_date: todayMyt(), customer_delivery_date: todayMyt(), crew: { driver: "Khalid", helper: null, lorry: null },
  delivery_orders: [{ id: "do-1", do_number: "DO-1", status: "LOADED" }],
  ...over,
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

const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ToastProvider><MemoryRouter><NotifyProvider><ConfirmProvider>
      <MobileDeliveryPlanning onPostage={null} showSoNote={false} onBack={() => {}} completedDoNumber={null} />
    </ConfirmProvider></NotifyProvider></MemoryRouter></ToastProvider>
  </QueryClientProvider>,
);

const LONG_NAME = "Contoh Interior Design And Renovation Sdn Bhd";
const WINDOW = "TIME AROUND 11:00PM TO 11:58PM";

afterEach(cleanup);

describe("a stop card shows who the customer is", () => {
  it("shows the whole customer name, with the time on a row of its own", async () => {
    orders = [stop({ debtor_name: LONG_NAME, time_range: WINDOW })];
    mount();
    const name = await screen.findByText(LONG_NAME);
    expect(name.style.textOverflow).toBe("");
    expect(name.style.whiteSpace).toBe("");
    const nameRow = name.parentElement?.parentElement;
    expect(nameRow?.textContent).toBe(`1${LONG_NAME}DO-1`);
    expect(nameRow?.contains(screen.getByText(WINDOW))).toBe(false);
  });

  it("shows the phone number, and calling it does not open the stop", async () => {
    orders = [stop({ phone: "+60123456789" })];
    mount();
    const call = await screen.findByRole("link", { name: /^Call Cust A/ });
    expect(call.getAttribute("href")).toBe("tel:+60123456789");
    expect(call.textContent).toMatch(/12.*345.*6789/);
    const click = createEvent.click(call);
    click.preventDefault();
    fireEvent(call, click);
    expect(screen.queryByText("Sales Order")).toBeNull();
  });

  it("leaves the phone out when there is none, and shows the status once when no time is set", async () => {
    orders = [stop({ phone: null, time_range: null })];
    mount();
    await screen.findByText("Cust A");
    expect(screen.queryByRole("link", { name: /^Call/ })).toBeNull();
    expect(document.querySelectorAll(".card .badge").length).toBe(1);
  });

  it("opens navigation with the town, not only the street and postcode", async () => {
    orders = [stop({ address: "1 JLN SU 26, SERING UKANG", postcode: "68000", city: "Ampang", customer_state: "Selangor" })];
    mount();
    fireEvent.click(await screen.findByText("Cust A"));
    const waze = await screen.findByRole("link", { name: "Waze" });
    expect(new URL(waze.getAttribute("href") ?? "").searchParams.get("q")).toBe("1 JLN SU 26, SERING UKANG, 68000 Ampang, Selangor");
  });
});
