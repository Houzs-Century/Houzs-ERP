import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { SoLiveLorries } from "../lib/so-live-lorries";

const data: SoLiveLorries = {
  now: "2026-12-16T02:00:00Z",
  dos: [{
    doId: "1", doNumber: "HC-DO-1", state: "later", date: "2026-12-18", timeRange: "10am-12pm",
    departedAt: null, arrivedAt: null, deliveredAt: null, lorry: null, live: null,
  }],
};

vi.mock("../lib/so-live-lorries", async (orig) => ({
  ...(await orig<typeof import("../lib/so-live-lorries")>()),
  useSoLiveLorries: () => ({ data, isLoading: false, isError: false, error: null }),
}));

vi.mock("../lib/so-parcels", async (orig) => ({
  ...(await orig<typeof import("../lib/so-parcels")>()),
  useSoParcels: () => ({ data: [], isError: false, error: null }),
}));

const { SoDeliveryTrackingCard } = await import("./SoDeliveryTracking");

describe("SoDeliveryTrackingCard show / hide", () => {
  beforeEach(() => localStorage.clear());

  test("open by default, the header hides the body and the choice is remembered", () => {
    const first = render(<SoDeliveryTrackingCard docNo="HC-SO-1" />);
    const header = screen.getByRole("button", { name: /Delivery tracking/ });
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("HC-DO-1")).toBeTruthy();

    fireEvent.click(header);
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("HC-DO-1")).toBeNull();
    first.unmount();

    render(<SoDeliveryTrackingCard docNo="HC-SO-2" />);
    expect(screen.getByRole("button", { name: /Delivery tracking/ }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("HC-DO-1")).toBeNull();
  });
});
