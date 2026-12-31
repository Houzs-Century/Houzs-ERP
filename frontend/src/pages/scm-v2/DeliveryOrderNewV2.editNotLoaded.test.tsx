import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock("../../vendor/scm/lib/authed-fetch", async (orig) => ({
  ...(await orig<typeof import("../../vendor/scm/lib/authed-fetch")>()),
  authedFetch,
}));
vi.mock("../../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => vi.fn() }));
vi.mock("../../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, permissions: ["*"] }, can: () => true, pageAccess: () => "full" }),
}));

import { DeliveryOrderNewV2 } from "./DeliveryOrderNewV2";

const DETAIL = "/delivery-orders-mfg/do-1";
const ANSWER = {
  deliveryOrder: {
    id: "do-1", do_number: "ZZTEST-DO-1", status: "DISPATCHED", so_doc_no: "", debtor_name: "ZZTEST Customer",
    address1: "1 ZZTEST Road", do_date: "2026-09-01", has_children: false,
  },
  items: [{ id: "it-1", item_code: "ZZTEST-MAT", item_group: "mattress", description: "ZZTEST Mattress", qty: 1 }],
};
const refused = () => Object.assign(new Error("ZZTEST refused"), { status: 403 });

let readDetail: () => Promise<unknown>;

beforeEach(() => {
  authedFetch.mockReset();
  authedFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET" && url === DETAIL) return readDetail();
    if (url.startsWith("/staff/pickable")) return { staff: [] };
    if (url.startsWith("/localities")) return { localities: [] };
    return {};
  });
});
afterEach(cleanup);

const mount = (url: string) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}>
        <DeliveryOrderNewV2 />
      </MemoryRouter>
    </QueryClientProvider>,
  );
const buttons = () => screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent.trim());
const FAILED = "Couldn't load this delivery order";
const LOADING = "Loading this delivery order…";

describe("DeliveryOrderNewV2 edit — the delivery order did not load", () => {
  it.each([
    ["the read is refused", async () => { throw refused(); }],
    ["the answer has no delivery order in it", async () => ({})],
  ])("when %s it gives no form and no Save, and Try again opens the form", async (_when, broken) => {
    readDetail = broken;
    mount("/scm/delivery-orders/new?edit=do-1");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(FAILED));
    expect(screen.getByRole("alert").textContent).toContain("Nothing has been changed. Load it before you edit.");
    expect(screen.getByRole("heading", { name: "Edit Delivery Order" })).toBeTruthy();
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(buttons()).toEqual(["Back to Delivery Orders", "Try again"]);

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(FAILED));

    readDetail = async () => ANSWER;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByDisplayValue("ZZTEST Customer")).toBeTruthy());
    expect(screen.getByDisplayValue("1 ZZTEST Road")).toBeTruthy();
    expect(screen.queryByText(FAILED)).toBeNull();
    expect(buttons()).toContain("Save changes");
  });

  it("while it loads it says so and gives no form and no Save", async () => {
    let answer: (v: unknown) => void = () => {};
    readDetail = () => new Promise((resolve) => { answer = resolve; });
    mount("/scm/delivery-orders/new?edit=do-1");
    expect(screen.getByRole("status").textContent).toBe(LOADING);
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(buttons()).toEqual(["Back to Delivery Orders"]);
    await waitFor(() => expect(authedFetch).toHaveBeenCalledWith(DETAIL, expect.anything()));
    answer(ANSWER);
    await waitFor(() => expect(screen.getByDisplayValue("ZZTEST Customer")).toBeTruthy());
    expect(screen.queryByText(LOADING)).toBeNull();
  });

  it("a new delivery order opens at once and asks for no delivery order", async () => {
    readDetail = async () => { throw refused(); };
    mount("/scm/delivery-orders/new");
    expect(screen.getByRole("heading", { name: "New Delivery Order" })).toBeTruthy();
    expect(buttons()).toContain("Create Delivery Order");
    expect(screen.queryByText(LOADING)).toBeNull();
    expect(authedFetch.mock.calls.some(([u]) => String(u).startsWith("/delivery-orders-mfg/"))).toBe(false);
  });
});
