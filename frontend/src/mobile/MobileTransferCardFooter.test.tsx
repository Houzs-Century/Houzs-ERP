import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authedFetch = vi.fn();
const onOpen = vi.fn();
let caps: string[] = [];
let answer = true;

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 88, permissions: [], position_capabilities: caps }, can: () => true, pageAccess: () => "full" }),
}));
vi.mock("../vendor/scm/lib/authed-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../vendor/scm/lib/authed-fetch")>()),
  authedFetch: (...a: unknown[]) => authedFetch(...a),
}));
vi.mock("../vendor/scm/components/ConfirmDialog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../vendor/scm/components/ConfirmDialog")>()),
  useConfirm: () => async () => answer,
}));

import { MobileModuleList, MODULE_CONFIGS } from "./MobileModuleList";

const TRANSFER = {
  id: "1", transfer_no: "TEST-ST-1", status: "POSTED", transfer_date: "2026-12-22", line_count: 1,
  ack_required: true, acknowledged_at: null as string | null,
  from_warehouse: { id: "w-a", code: "ALPHA", name: "Alpha" }, to_warehouse: { id: "w-b", code: "BETA", name: "Beta" },
};
const acknowledged = () => authedFetch.mock.calls.filter(([p]) => String(p).endsWith("/acknowledge")).length;

beforeEach(() => {
  caps = ["scm.transfer.acknowledge"];
  answer = true;
  onOpen.mockReset();
  let current = { ...TRANSFER };
  authedFetch.mockReset();
  authedFetch.mockImplementation((path: string) => {
    if (path === "/stock-transfers") return Promise.resolve({ transfers: [current] });
    if (path.endsWith("/acknowledge")) {
      current = { ...current, acknowledged_at: "2026-12-28T02:00:00Z" };
      return Promise.resolve({ transfer: current });
    }
    return Promise.resolve({
      transfer: current,
      lines: [{ id: "l1", item_code: "PILLOW", product_name: "Pillow", variant_key: "", qty: 4, notes: null, rack_label: "B2.1" }],
    });
  });
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const renderList = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MobileModuleList config={MODULE_CONFIGS["stock-transfers"]!} onOpen={onOpen} />
  </QueryClientProvider>,
);

describe("the phone's stock transfer card", () => {
  it("shows the items in place", async () => {
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Show items TEST-ST-1" }));
    expect(await screen.findByText("Pillow")).toBeTruthy();
    expect(screen.getByText("Rack B2.1")).toBeTruthy();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("acknowledges from the list and the button goes", async () => {
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Acknowledge TEST-ST-1" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Acknowledge TEST-ST-1" })).toBeNull());
    expect(acknowledged()).toBe(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("records nothing when the question is declined", async () => {
    answer = false;
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Acknowledge TEST-ST-1" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Acknowledge TEST-ST-1" })).toBeTruthy());
    expect(acknowledged()).toBe(0);
  });

  it("offers no acknowledge without the capability", async () => {
    caps = [];
    renderList();
    expect(await screen.findByRole("button", { name: "Show items TEST-ST-1" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Acknowledge/ })).toBeNull();
  });
});
