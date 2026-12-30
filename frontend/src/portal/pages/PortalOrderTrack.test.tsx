import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { PortalApp } from "../PortalApp";
import { headline, rangeText, refetchEvery, type OrderTrack, type TrackedLorry, type TrackedParcel } from "../orderTrack";
import { portalApi, PortalApiError } from "../portalApi";

const lorry = (over: Partial<TrackedLorry> = {}): TrackedLorry => ({ step: "scheduled", at: null, date: "2026-12-31", timeRange: "10am - 1pm", items: [{ name: "Sofa", qty: 1 }], ...over });
const parcel = (over: Partial<TrackedParcel> = {}): TrackedParcel => ({
  courier: "SPX", trackingNo: "SPXMY1", trackingUrl: "https://spx.test/t/SPXMY1", stage: "on_the_way", at: "2026-12-29T06:15:00Z", expectedDelivery: { from: "2026-12-31", to: "2027-01-02" },
  steps: [{ stage: "preparing", at: "2026-12-28T02:00:00Z" }, { stage: "preparing", at: "2026-12-28T09:00:00Z" }, { stage: "on_the_way", at: "2026-12-29T06:15:00Z" }],
  items: [{ name: "Cushion", qty: 2, otherSo: null }], ...over,
});
const track = (over: Partial<OrderTrack> = {}): OrderTrack => ({ soNumber: "SO-1", allDelivered: false, lorries: [], parcels: [], waiting: [], ...over });

const get = vi.spyOn(portalApi, "get");
const writeText = vi.fn(async () => {});
function open() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/portal/order/q3J8vN2xT0aBcD4eFgH5iw"]}><PortalApp /></MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => { vi.stubGlobal("navigator", Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText } })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); get.mockReset(); writeText.mockReset(); });

describe("the customer's page of one SO", () => {
  it("shows a parcel with its steps in Malaysian time, its number to copy and SPX's own page", async () => {
    get.mockResolvedValue(track({ parcels: [parcel()] }));
    open();
    const card = within(await screen.findByRole("region", { name: "SPX parcel" }));
    expect(get).toHaveBeenCalledWith("/api/public/track-order/q3J8vN2xT0aBcD4eFgH5iw", "");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Your order is on the way");
    expect(card.getByText("Expected 31 Dec - 2 Jan")).toBeTruthy();
    expect(card.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Cushionx2", "Preparing28 Dec, 10:00 AM", "On the way29 Dec, 2:15 PM", "Out for delivery", "Delivered"]);
    const link = card.getByRole("link", { name: "Track on SPX" });
    expect([link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel")]).toEqual(["https://spx.test/t/SPXMY1", "_blank", "noopener noreferrer"]);
    fireEvent.click(card.getByRole("button", { name: "Copy" }));
    expect(await card.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith("SPXMY1");
  });

  it("says so when the number could not be copied", async () => {
    writeText.mockRejectedValue(new Error("no"));
    get.mockResolvedValue(track({ parcels: [parcel()] }));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("button", { name: "Not copied" })).toBeTruthy();
  });

  it("a delayed parcel shows one sentence and its number, and no button", async () => {
    get.mockResolvedValue(track({ lorries: [lorry()], parcels: [parcel({ stage: "delayed", at: null, expectedDelivery: null })] }));
    open();
    const card = within(await screen.findByRole("region", { name: "SPX parcel" }));
    expect(card.getByText("Delivery delayed. Our staff will contact you.")).toBeTruthy();
    expect(card.getByText("SPXMY1")).toBeTruthy();
    expect([...card.queryAllByRole("button"), ...card.queryAllByRole("link")]).toEqual([]);
  });

  it("a parcel without a page from SPX keeps Copy only", async () => {
    get.mockResolvedValue(track({ parcels: [parcel({ trackingUrl: null })] }));
    open();
    expect(await screen.findByRole("button", { name: "Copy" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Track on/ })).toBeNull();
  });

  it("numbers the parcels, names another SO's goods and lists what is still to come", async () => {
    get.mockResolvedValue(track({
      lorries: [lorry({ step: "on_the_way", at: "2026-12-31T02:20:00Z" })],
      parcels: [parcel({ stage: "delivered", at: "2026-12-30T01:00:00Z" }), parcel({ trackingNo: "SPXMY2", items: [{ name: "Mat", qty: 1, otherSo: "SO-2" }] })],
      waiting: [{ name: "Chair", qty: 4 }],
    }));
    open();
    expect(await screen.findByText("Your order comes in 3 deliveries so far")).toBeTruthy();
    expect(screen.getByText("1 of 3 delivered. Some items are still being arranged.")).toBeTruthy();
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["Houzs Century lorry", "SPX parcel 1 of 2", "SPX parcel 2 of 2", "Still to come"]);
    for (const text of ["Thu, 31 Dec, 10am - 1pm", "Left at 10:20 AM", "Delivered on Wed, 30 Dec", "From your order SO-2"]) expect(screen.getByText(text)).toBeTruthy();
  });

  it("a wrong, revoked or finished link says it is not valid", async () => {
    get.mockRejectedValue(new PortalApiError(404, "x"));
    open();
    expect(await screen.findByText("Link not valid")).toBeTruthy();
  });

  it("another failure offers to try again", async () => {
    get.mockRejectedValueOnce(new PortalApiError(503, "Tracking is not available right now."));
    open();
    get.mockResolvedValue(track({ lorries: [lorry()] }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Your delivery is booked")).toBeTruthy();
  });
});

describe("the words at the top", () => {
  it.each<[string, Partial<OrderTrack>, string, string]>([
    ["one lorry", { lorries: [lorry()] }, "Your delivery is booked", "Thu, 31 Dec, 10am - 1pm"],
    ["a lorry without a day", { lorries: [lorry({ date: null, timeRange: null })] }, "Your delivery is booked", "We will message you the delivery day."],
    ["an arrived lorry", { lorries: [lorry({ step: "arrived" })] }, "Our lorry has arrived", "It comes with our own lorry."],
    ["a delayed parcel alone", { parcels: [parcel({ stage: "delayed" })] }, "Your parcel is delayed", "Our staff will contact you."],
    ["one delivery and goods to come", { parcels: [parcel()], waiting: [{ name: "Chair", qty: 1 }] }, "Your order comes in 1 delivery so far", "Some items are still being arranged."],
    ["only goods to come", { waiting: [{ name: "Chair", qty: 1 }] }, "Your order is being arranged", "We will message you when the delivery date is set."],
    ["nothing at all", {}, "No delivery to show yet", "We will message you when there is one."],
    ["everything delivered", { allDelivered: true, lorries: [lorry({ step: "delivered" })] }, "Everything has been delivered", "Thank you for shopping with us."],
  ])("%s", (_name, over, title, detail) => {
    expect(headline(track(over))).toEqual({ title, detail });
  });

  it("writes a range once per month", () => {
    expect([rangeText({ from: "2026-12-30", to: "2026-12-31" }), rangeText({ from: "2026-12-31", to: "2026-12-31" })]).toEqual(["30 - 31 Dec", "31 Dec"]);
  });

  it("stops asking once all is delivered or the link is gone, and goes on after a failure", () => {
    expect([refetchEvery(track(), null), refetchEvery(undefined, new PortalApiError(503, "x")), refetchEvery(track({ allDelivered: true }), null), refetchEvery(track(), new PortalApiError(404, "x"))]).toEqual([120_000, 120_000, false, false]);
  });
});
