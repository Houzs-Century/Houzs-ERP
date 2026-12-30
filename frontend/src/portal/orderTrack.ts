import { PortalApiError } from "./portalApi";
import type { PortalStatusColor } from "./types";

export type TrackedItem = { name: string; qty: number };
export type LorryStep = "scheduled" | "on_the_way" | "arrived" | "delivered";
export type TrackedLorry = { step: LorryStep; at: string | null; date: string | null; timeRange: string | null; items: TrackedItem[] };
export type ParcelStep = "preparing" | "on_the_way" | "out_for_delivery" | "delivered";
export type TrackedParcel = {
  courier: "SPX" | null; trackingNo: string | null; trackingUrl: string | null; stage: ParcelStep | "delayed"; at: string | null;
  expectedDelivery: { from: string; to: string } | null;
  steps: Array<{ stage: ParcelStep; at: string }>;
  items: Array<TrackedItem & { otherSo: string | null }>;
};
/** The answer of `GET /api/public/track-order/:code` (backend/src/scm/lib/customer-tracking.ts). */
export type OrderTrack = { soNumber: string; allDelivered: boolean; lorries: TrackedLorry[]; parcels: TrackedParcel[]; waiting: TrackedItem[] };

const REFETCH_MS = 120_000;

const parts = (at: Date, timeZone: string) => {
  const p = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone }).formatToParts(at);
  const of = (type: Intl.DateTimeFormatPartTypes) => p.find((x) => x.type === type)?.value ?? "";
  return { weekday: of("weekday"), day: of("day"), month: of("month").slice(0, 3), time: `${Number(of("hour")) || 12}:${of("minute")} ${of("dayPeriod").toUpperCase()}` };
};
const dayParts = (day: string) => parts(new Date(`${day}T00:00:00Z`), "UTC");
const momentParts = (at: string) => parts(new Date(at), "Asia/Kuala_Lumpur");

/** "Thu, 31 Dec" for a calendar day. */
export function dayText(day: string): string {
  const d = dayParts(day);
  return `${d.weekday}, ${d.day} ${d.month}`;
}

/** "10:20 AM", Malaysian time. */
export const timeText = (at: string): string => momentParts(at).time;

/** "28 Dec, 10:00 AM", Malaysian time. */
export function momentText(at: string): string {
  const d = momentParts(at);
  return `${d.day} ${d.month}, ${d.time}`;
}

/** The day of a moment, "Wed, 30 Dec", Malaysian time. */
export function momentDayText(at: string): string {
  const d = momentParts(at);
  return `${d.weekday}, ${d.day} ${d.month}`;
}

/** "31 Dec - 2 Jan", "30 - 31 Dec", or one day. */
export function rangeText({ from, to }: { from: string; to: string }): string {
  const a = dayParts(from);
  const b = dayParts(to);
  if (from === to) return `${b.day} ${b.month}`;
  return a.month === b.month ? `${a.day} - ${b.day} ${b.month}` : `${a.day} ${a.month} - ${b.day} ${b.month}`;
}

export const LORRY_PILL: Record<LorryStep, { label: string; color: PortalStatusColor }> = {
  scheduled: { label: "Scheduled", color: "grey" },
  on_the_way: { label: "On the way", color: "blue" },
  arrived: { label: "Arrived", color: "blue" },
  delivered: { label: "Delivered", color: "green" },
};
export const PARCEL_PILL: Record<TrackedParcel["stage"], { label: string; color: PortalStatusColor }> = {
  preparing: { label: "Preparing", color: "grey" },
  on_the_way: { label: "On the way", color: "blue" },
  out_for_delivery: { label: "Out for delivery", color: "blue" },
  delivered: { label: "Delivered", color: "green" },
  delayed: { label: "Delayed", color: "amber" },
};

export type StepRow = { label: string; when: string | null; state: "past" | "now" | "next" };
const rows = (labels: readonly string[], now: number, when: ReadonlyArray<string | null>): StepRow[] =>
  labels.map((label, i) => ({ label, when: when[i] ?? null, state: i < now ? "past" : i === now ? "now" : "next" }));

const LORRY_STEPS: readonly LorryStep[] = ["scheduled", "on_the_way", "arrived", "delivered"];
const plannedText = (l: TrackedLorry): string | null => (l.date ? [dayText(l.date), l.timeRange].filter(Boolean).join(", ") : null);

export function lorrySteps(l: TrackedLorry): StepRow[] {
  return rows(["Delivery booked", "On the way", "Arrived", "Delivered"], LORRY_STEPS.indexOf(l.step), [
    plannedText(l) ?? (l.step === "scheduled" ? "We will message you the delivery day." : null),
    l.step === "on_the_way" && l.at ? `Left at ${timeText(l.at)}` : null,
    l.step === "arrived" && l.at ? timeText(l.at) : null,
  ]);
}

/** The headline when the parcel is the only delivery, in the order of the steps. */
const ONE_PARCEL: Record<ParcelStep, string> = {
  preparing: "Your parcel is being prepared", on_the_way: "Your order is on the way", out_for_delivery: "Your order is out for delivery", delivered: "Your parcel has been delivered",
};
const PARCEL_STEPS = Object.keys(ONE_PARCEL) as ParcelStep[];

export function parcelSteps(p: TrackedParcel & { stage: ParcelStep }): StepRow[] {
  const now = PARCEL_STEPS.indexOf(p.stage);
  const firstAt = (stage: ParcelStep) => p.steps.filter((s) => s.stage === stage).map((s) => s.at).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? (stage === p.stage ? p.at : null);
  return rows(PARCEL_STEPS.map((s) => PARCEL_PILL[s].label), now, PARCEL_STEPS.map((s, i) => {
    const at = i <= now ? firstAt(s) : null;
    return at ? momentText(at) : null;
  }));
}

export type Headline = { title: string; detail: string };
const ONE_LORRY: Record<Exclude<LorryStep, "delivered">, string> = {
  scheduled: "Your delivery is booked", on_the_way: "Your order is on the way", arrived: "Our lorry has arrived",
};

function oneDelivery({ lorries: [lorry], parcels: [parcel] }: OrderTrack): Headline | null {
  if (lorry && lorry.step !== "delivered") {
    const detail = lorry.step === "scheduled" ? plannedText(lorry) ?? "We will message you the delivery day." : "It comes with our own lorry.";
    return { title: ONE_LORRY[lorry.step], detail };
  }
  if (parcel?.stage === "delayed") return { title: "Your parcel is delayed", detail: "Our staff will contact you." };
  if (parcel) return { title: ONE_PARCEL[parcel.stage], detail: `It comes as one ${parcel.courier ? `${parcel.courier} ` : ""}parcel.` };
  return null;
}

/** The two lines at the top of the page. */
export function headline(t: OrderTrack): Headline {
  if (t.allDelivered) return { title: "Everything has been delivered", detail: "Thank you for shopping with us." };
  const total = t.lorries.length + t.parcels.length;
  const more = t.waiting.length > 0;
  if (total === 0) return more
    ? { title: "Your order is being arranged", detail: "We will message you when the delivery date is set." }
    : { title: "No delivery to show yet", detail: "We will message you when there is one." };
  const one = total === 1 && !more ? oneDelivery(t) : null;
  if (one) return one;
  const done = t.lorries.filter((l) => l.step === "delivered").length + t.parcels.filter((p) => p.stage === "delivered").length;
  return {
    title: `Your order comes in ${total} ${total === 1 ? "delivery" : "deliveries"}${more ? " so far" : ""}`,
    detail: [total > 1 ? `${done} of ${total} delivered${more ? "." : ""}` : "", more ? "Some items are still being arranged." : ""].filter(Boolean).join(" "),
  };
}

/** True when the server says the link is wrong, revoked or finished. */
export const linkIsGone = (error: unknown): boolean => error instanceof PortalApiError && error.status === 404;

/** How often an open page asks again; it stops once there is nothing left to change. */
export const refetchEvery = (data: OrderTrack | undefined, error: unknown): number | false => (linkIsGone(error) || data?.allDelivered ? false : REFETCH_MS);
