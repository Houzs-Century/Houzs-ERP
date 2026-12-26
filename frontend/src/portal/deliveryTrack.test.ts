import { describe, expect, it } from "vitest";
import { showTrackMap, trackHeadline, trackRefetchMs, type DeliveryTrack } from "./deliveryTrack";
import { canShareTracking, trackingLinkUrl } from "../vendor/scm/lib/delivery-tracking-link";

const base: DeliveryTrack = {
  doNumber: "HC-DO-1",
  phase: "on_the_way",
  deliveryDate: "2026-12-11",
  timeRange: null,
  deliveredAt: null,
  mapAllowed: true,
  lorry: { lat: 3.1, lng: 101.6, recordedAt: "2026-12-11T02:00:00Z", heading: 90 },
  destination: { lat: 3.15, lng: 101.7 },
  etaMin: 20,
};

describe("customer delivery tracking page", () => {
  it("shows the map only while on the way, under the open cap, with a key and a position", () => {
    expect(showTrackMap(base, "key")).toBe(true);
    expect(showTrackMap({ ...base, mapAllowed: false }, "key")).toBe(false);
    expect(showTrackMap(base, "")).toBe(false);
    expect(showTrackMap({ ...base, lorry: null }, "key")).toBe(false);
    expect(showTrackMap({ ...base, phase: "scheduled" }, "key")).toBe(false);
    expect(showTrackMap({ ...base, phase: "arrived" }, "key")).toBe(false);
  });

  it("refreshes every 30 s on the way, every minute otherwise, and stops once delivered", () => {
    expect(trackRefetchMs(base)).toBe(30_000);
    expect(trackRefetchMs({ ...base, phase: "scheduled" })).toBe(60_000);
    expect(trackRefetchMs({ ...base, phase: "delivered" })).toBe(false);
    expect(trackRefetchMs(undefined)).toBe(false);
  });

  it("tells the customer the ETA, or that the position is not available", () => {
    expect(trackHeadline(base).detail).toContain("About 20 minutes away");
    expect(trackHeadline({ ...base, lorry: null, etaMin: null }).detail).toContain("not available right now");
  });

  it("names the scheduled date and time window", () => {
    expect(trackHeadline({ ...base, phase: "scheduled", timeRange: "10am-12pm" }).detail).toContain("on 2026-12-11, 10am-12pm");
  });
});

describe("staff tracking link", () => {
  it("builds the full link from the server path", () => {
    expect(trackingLinkUrl("/portal/delivery/abc", "https://erp.example/")).toBe("https://erp.example/portal/delivery/abc");
  });

  it("offers no link for a cancelled order", () => {
    expect(canShareTracking("CANCELLED")).toBe(false);
    expect(canShareTracking("cancelled")).toBe(false);
    expect(canShareTracking("LOADED")).toBe(true);
  });
});
