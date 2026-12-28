import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { ConfirmProvider } from "../vendor/scm/components/ConfirmDialog";
import { NotifyProvider } from "../vendor/scm/components/NotifyDialog";
import { PromptProvider } from "../vendor/scm/components/PromptDialog";
import { writeAuthToken } from "../lib/authToken";

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 2, name: "Demo", permissions: [] }, can: () => false, canAny: () => false, pageAccess: () => "full" }),
}));
vi.mock("../components/scm-v2/DeliveryMapPanel", () => ({ DeliveryMapPanel: () => null }));

import { MobileLastMileBoard } from "./MobileLastMileBoard";
import { MobileSODetail } from "./MobileSODetail";

let down: RegExp | null = null;
const order = { doc_no: "DEMO-SO-1", so_date: "2026-12-01", debtor_name: "Demo Customer", status: "CONFIRMED", currency: "MYR", line_count: 0 };

const reply = (status: number, body: object) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

function server(input: RequestInfo | URL) {
  const path = new URL(String(input instanceof Request ? input.url : input), "https://erp.test").pathname;
  if (down?.test(path)) return reply(400, { error: "refused" });
  if (path.endsWith("/mfg-sales-orders/DEMO-SO-1/payments")) return reply(200, { payments: [] });
  if (path.endsWith("/mfg-sales-orders/DEMO-SO-1")) return reply(200, { salesOrder: order, items: [] });
  if (path.endsWith("/trips/day")) return reply(200, { trips: [] });
  if (path.endsWith("/delivery-planning")) return reply(200, { orders: [], counts: { ALL: 0, DELIVERED: 0 }, regions: [], band: { page_count: 1 } });
  return reply(403, { error: "not part of this test" });
}

const show = (ui: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><NotifyProvider><ConfirmProvider><PromptProvider>{ui}</PromptProvider></ConfirmProvider></NotifyProvider></MemoryRouter>
  </QueryClientProvider>,
);
const panel = (title: string) => within(screen.getByRole("heading", { name: new RegExp(`^${title}`) }).closest("section")!);

beforeEach(() => {
  down = null;
  vi.stubGlobal("fetch", vi.fn(server));
  writeAuthToken("demo-token", false);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the Last Mile board on a phone", () => {
  it.each([["the trips", /\/trips\/day$/], ["the orders", /\/delivery-planning$/]])("when %s do not load: dashes and a retry, and the retry brings the day back", async (_name, what) => {
    down = what;
    show(<MobileLastMileBoard onBack={() => {}} onOpen={() => {}} />);
    await waitFor(() => expect(panel("Needs attention").getByRole("alert").textContent).toContain("Couldn't load this list."));
    expect(panel("Lorries").getByRole("alert").textContent).toContain("Couldn't load the lorries.");
    expect(screen.queryByText("Nothing is late or at risk.")).toBeNull();
    expect(screen.queryByText("No lorry has a job on this day.")).toBeNull();
    expect(panel("Today").queryByText("0")).toBeNull();
    expect(panel("Fleet status").queryByText("0/0")).toBeNull();

    down = null;
    fireEvent.click(panel("Needs attention").getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByText("Nothing is late or at risk.")).toBeTruthy());
    expect(screen.getByText("No lorry has a job on this day.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(panel("Today").getAllByText("0").length).toBeGreaterThan(0);
  });
});

describe("a sales order's payments on a phone", () => {
  it("that do not load are not called none: it says so, and the retry reads them again", async () => {
    down = /\/payments$/;
    show(<MobileSODetail docNo="DEMO-SO-1" onBack={() => {}} onAddLine={null} />);
    const said = await screen.findByText(/Couldn't load the payments\. Some may already be recorded\./);
    expect(screen.queryByText("No payments recorded.")).toBeNull();
    down = null;
    fireEvent.click(within(said.closest<HTMLElement>("[role=alert]")!).getByRole("button", { name: "Try again" }));
    await screen.findByText("No payments recorded.");
    expect(screen.queryByText(/Couldn't load the payments/)).toBeNull();
  });
});
