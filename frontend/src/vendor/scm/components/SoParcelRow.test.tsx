import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { SoLiveLorries, TrackedDo } from "../lib/so-live-lorries";
import type { SoParcel } from "../lib/so-parcels";

const lorry: TrackedDo = {
  doId: "1", doNumber: "HC-DO-1", state: "later", date: "2026-12-30", timeRange: null,
  departedAt: null, arrivedAt: null, deliveredAt: null, lorry: null, live: null,
};
const parcel = (over: Partial<SoParcel> = {}): SoParcel => ({
  doId: "2", doNumber: "HC-DO-2", courier: "SPX", trackingNo: "SPXMY000000000001", status: "DELIVERING", statusLabel: "Delivering",
  statusAt: "2026-12-26T01:00:00Z", bookedAt: "2026-12-24T01:00:00Z", expectedDelivery: { from: "2026-12-26", to: "2026-12-27" }, fromCourier: true,
  steps: [{ status: "IN_TRANSIT", statusLabel: "In Transit", at: "2026-12-25T01:00:00Z" }, { status: "DELIVERING", statusLabel: "Delivering", at: "2026-12-26T01:00:00Z" }],
  items: [{ name: "Pillow", qty: 2, otherSo: null }, { name: "Bolster", qty: 1, otherSo: "HC-SO-2" }], ...over,
});

let lorries: { data?: SoLiveLorries; isLoading: boolean; isError: boolean; error: Error | null };
let parcels: { data?: SoParcel[]; isError: boolean; error: Error | null };
vi.mock("../lib/so-live-lorries", async (orig) => ({ ...(await orig<typeof import("../lib/so-live-lorries")>()), useSoLiveLorries: () => lorries }));
vi.mock("../lib/so-parcels", async (orig) => ({ ...(await orig<typeof import("../lib/so-parcels")>()), useSoParcels: () => parcels }));
const { SoDeliveryTrackingCard } = await import("./SoDeliveryTracking");

const show = (dos: TrackedDo[], list: SoParcel[]) => {
  lorries = { data: { now: "2026-12-26T02:00:00Z", dos }, isLoading: false, isError: false, error: null };
  parcels = { data: list, isError: false, error: null };
  return render(<SoDeliveryTrackingCard docNo="HC-SO-1" />);
};

describe("SPX parcels in the Delivery tracking card", () => {
  beforeEach(() => localStorage.clear());

  test("an SO with only a parcel shows it open: days, steps newest first, items and number", () => {
    show([], [parcel()]);
    expect(screen.getAllByText("12/26 - 12/27").length).toBeGreaterThan(0);
    const steps = within(screen.getByRole("list", { name: "SPX steps" })).getAllByRole("listitem").map((li) => li.textContent);
    expect(steps[0]).toContain("Delivering");
    expect(steps[1]).toContain("In Transit");
    expect(screen.getByText("For HC-SO-2")).toBeTruthy();
    expect(screen.queryByText("For HC-SO-1")).toBeNull();
    expect(screen.getByText("SPXMY000000000001")).toBeTruthy();
  });

  test("beside a lorry DO both start closed and the parcel opens by itself", () => {
    show([lorry], [parcel()]);
    expect(screen.getByText("HC-DO-1")).toBeTruthy();
    expect(screen.queryByText("In this parcel")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /HC-DO-2/ }));
    expect(screen.getByText("In this parcel")).toBeTruthy();
  });

  test("a problem says SPX's words and promises no day", () => {
    show([], [parcel({ status: "PROBLEM", statusLabel: "Pickup Failed" })]);
    expect(screen.getByText("SPX reported a problem: Pickup Failed.")).toBeTruthy();
    expect(screen.queryByText("Expected delivery")).toBeNull();
  });

  test("no steps from SPX is said, and a cancelled order has no progress", () => {
    const first = show([], [parcel({ fromCourier: false, steps: [], expectedDelivery: null })]);
    expect(screen.getByText(/steps from SPX are not available right now/)).toBeTruthy();
    first.unmount();
    show([], [parcel({ status: "CANCELLED", statusLabel: "Cancelled" })]);
    expect(screen.queryByText("In transit")).toBeNull();
  });

  test("the card is hidden without any DO, and a parcel failure leaves the lorry rows", () => {
    const first = show([], []);
    expect(first.container.textContent).toBe("");
    first.unmount();
    lorries = { data: { now: "2026-12-26T02:00:00Z", dos: [lorry] }, isLoading: false, isError: false, error: null };
    parcels = { data: undefined, isError: true, error: new Error("no answer") };
    render(<SoDeliveryTrackingCard docNo="HC-SO-1" />);
    expect(screen.getByText("HC-DO-1")).toBeTruthy();
    expect(screen.getByText(/SPX parcels could not load: no answer/)).toBeTruthy();
  });
});
