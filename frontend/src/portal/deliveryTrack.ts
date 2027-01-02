/** The customer's live delivery page: what GET /api/public/delivery-track/:token returns (owner 2026-12-11). */
export type TrackPhase = "scheduled" | "on_the_way" | "arrived" | "delivered";

export type TrackPoint = { lat: number; lng: number };

export type DeliveryTrack = {
  doNumber: string;
  phase: TrackPhase;
  deliveryDate: string | null;
  timeRange: string | null;
  deliveredAt: string | null;
  mapAllowed: boolean;
  lorry: (TrackPoint & { recordedAt: string; heading: number | null }) | null;
  destination: TrackPoint | null;
  etaMin: number | null;
};

/** Only a page OPEN costs a Google map load; refreshes are free, so the lorry moves every 30 s while it is on the way. */
export function trackRefetchMs(t: DeliveryTrack | undefined): number | false {
  if (!t || t.phase === "delivered") return false;
  return t.phase === "on_the_way" ? 30_000 : 60_000;
}

/** The map shows only while the lorry is heading here, the link is under its open cap, a key exists and there is a fix. */
export function showTrackMap(t: DeliveryTrack, mapsKey: string): boolean {
  return t.phase === "on_the_way" && t.mapAllowed && mapsKey !== "" && t.lorry != null;
}

export function trackHeadline(t: DeliveryTrack): { title: string; detail: string } {
  if (t.phase === "delivered") return { title: "Delivered", detail: "Your order has been delivered. Thank you for choosing Houzs Century." };
  if (t.phase === "arrived") return { title: "Our team has arrived", detail: "The delivery team is at your address now." };
  if (t.phase === "on_the_way") {
    const eta = t.etaMin != null ? `About ${t.etaMin} minutes away.` : "Arriving soon.";
    const where = t.lorry ? "" : " The lorry's live position is not available right now; this page updates by itself.";
    return { title: "On the way to you", detail: `${eta}${where}` };
  }
  const when = t.deliveryDate ? ` on ${t.deliveryDate}${t.timeRange ? `, ${t.timeRange}` : ""}` : "";
  return {
    title: "Delivery scheduled",
    detail: `Your order is scheduled for delivery${when}. The live map opens here when the driver is on the way to you.`,
  };
}
