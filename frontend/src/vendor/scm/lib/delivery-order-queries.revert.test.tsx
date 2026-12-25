import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { authedFetch, serviceNotify } = vi.hoisted(() => ({ authedFetch: vi.fn(), serviceNotify: vi.fn(async () => {}) }));
vi.mock("./authed-fetch", async (orig) => ({ ...(await orig<typeof import("./authed-fetch")>()), authedFetch }));
vi.mock("./dialog-service", async (orig) => ({ ...(await orig<typeof import("./dialog-service")>()), serviceNotify }));

import { useRevertMfgDeliveryOrder } from "./delivery-order-queries";
import { DELIVERY_ISSUES_KEY } from "./delivery-issue-queries";
import { DELIVERY_PROBLEMS_KEY } from "./delivery-problem-queries";

const undo = { id: "do-1", toStatus: "DISPATCHED" as const, reason: "Pressed by mistake" };
function press() {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const dropped = vi.spyOn(qc, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const hook = renderHook(() => useRevertMfgDeliveryOrder(), { wrapper });
  act(() => { hook.result.current.mutate(undo); });
  return { hook, droppedKeys: () => dropped.mock.calls.map((c) => c[0]?.queryKey) };
}

describe("undoing a delivery", () => {
  beforeEach(() => { authedFetch.mockReset(); serviceNotify.mockClear(); });

  it("refreshes the delivery and the Delivery Problems lists, and says nothing more when all of it followed", async () => {
    authedFetch.mockResolvedValue({ ok: true, status: "DISPATCHED" });
    const { hook, droppedKeys } = press();
    await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
    const [url, init] = authedFetch.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("/delivery-orders-mfg/do-1/revert");
    expect(JSON.parse(String(init.body))).toEqual({ toStatus: "DISPATCHED", reason: "Pressed by mistake" });
    for (const key of [["mfg-delivery-orders"], ["mfg-delivery-order-detail", "do-1"], DELIVERY_PROBLEMS_KEY, DELIVERY_ISSUES_KEY]) {
      expect(droppedKeys()).toContainEqual(key);
    }
    expect(serviceNotify).not.toHaveBeenCalled();
  });

  it("tells the person what did not follow", async () => {
    authedFetch.mockResolvedValue({ ok: true, status: "DISPATCHED", warnings: ["The driver's Problem on HC-DO-1 still reads as counted delivered."] });
    press();
    await waitFor(() => expect(serviceNotify).toHaveBeenCalledWith({
      title: "The delivery order moved back, but not everything followed",
      body: "The driver's Problem on HC-DO-1 still reads as counted delivered.", tone: "error",
    }));
  });

  it("shows the server's refusal in its own words", async () => {
    authedFetch.mockRejectedValue(new Error("The crew reported a delivery issue on this order. First mark it handled on Delivery Problems, then undo the delivery."));
    press();
    await waitFor(() => expect(serviceNotify).toHaveBeenCalledWith(expect.objectContaining({ title: "Revert failed", body: expect.stringContaining("First mark it handled on Delivery Problems") })));
  });
});
