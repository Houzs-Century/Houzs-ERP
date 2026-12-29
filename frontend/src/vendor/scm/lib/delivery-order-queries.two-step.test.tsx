import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ asked: vi.fn() }));
vi.mock("./authed-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./authed-fetch")>()),
  authedFetch: (path: string) => h.asked(path),
}));

import { useMfgDeliveryOrdersPaged } from "./delivery-order-queries";

const fresh = () => {
  const client = new QueryClient();
  return { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> };
};
const page = { deliveryOrders: [{ id: "b" }, { id: "a" }], total: 2, page: 0, pageSize: 50, statusCounts: { all: 2 } };
const paths = () => h.asked.mock.calls.map(([p]) => String(p));

beforeEach(() => { h.asked.mockReset(); });

describe("useMfgDeliveryOrdersPaged", () => {
  it("shows the orders first and fills the rest in when it arrives", async () => {
    let answer: (v: unknown) => void = () => {};
    h.asked.mockImplementation((p: string) => (p.includes("/list-rest") ? new Promise((r) => { answer = r; }) : Promise.resolve(page)));
    const { result } = renderHook(() => useMfgDeliveryOrdersPaged({ enabled: true, page: 0, pageSize: 50 }), fresh());
    await waitFor(() => expect(result.current.rest.pending).toBe(true));
    expect(result.current.data?.deliveryOrders).toEqual([{ id: "b" }, { id: "a" }]);
    expect(paths()[0]).toContain("rest=later");
    await act(async () => answer({ rest: { a: { source_pos: ["PO-1"], lines: [{ id: "l" }] } }, mrp: null }));
    await waitFor(() => expect(result.current.rest.pending).toBe(false));
    expect(result.current.data?.deliveryOrders).toEqual([{ id: "b", lines: [] }, { id: "a", source_pos: ["PO-1"], lines: [{ id: "l" }] }]);
    expect(paths()).toHaveLength(2);
  });

  it("asks nothing more for a phone look-up, or when the server already sent whole rows", async () => {
    h.asked.mockResolvedValue(page);
    const phone = renderHook(() => useMfgDeliveryOrdersPaged({ headsOnly: true, enabled: true, page: 0, pageSize: 50 }), fresh());
    await waitFor(() => expect(phone.result.current.data).toBeDefined());
    h.asked.mockResolvedValue({ ...page, deliveryOrders: [{ id: "a", lines: [] }] });
    const old = renderHook(() => useMfgDeliveryOrdersPaged({ enabled: true, page: 0, pageSize: 50 }), fresh());
    await waitFor(() => expect(old.result.current.data).toBeDefined());
    expect(paths().some((p) => p.includes("/list-rest"))).toBe(false);
  });

  it("says so when the rest cannot be loaded, and keeps the orders", async () => {
    const refused = Object.assign(new Error("no"), { status: 400 });
    h.asked.mockImplementation((p: string) => (p.includes("/list-rest") ? Promise.reject(refused) : Promise.resolve(page)));
    const { result } = renderHook(() => useMfgDeliveryOrdersPaged({ enabled: true, page: 0, pageSize: 50 }), fresh());
    await waitFor(() => expect(result.current.rest.failed).toBe(true), { timeout: 5000 });
    expect(result.current.data?.deliveryOrders).toHaveLength(2);
  });
});
