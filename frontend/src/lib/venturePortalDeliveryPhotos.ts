import { useCallback, useState } from "react";
import { api } from "../api/client";
import { useQuery } from "../hooks/useQuery";
import { fmtDateTime } from "../../../shared/src/vendor/shared/format";
import type { VpNote, VpTone } from "./venturePortalFeed";

export const VP_PHOTOS_PATH = "/api/scm/venture-portal-feed/delivery-photos";

/** One delivery that did not go through, or went without something. */
export interface VpPhotosProblem {
  deliveryId: string;
  doNo: string;
  outcome: "sent" | "failed" | "retry" | null;
  note: string;
  at: string | null;
}

/** What GET /venture-portal-feed/delivery-photos answers. */
export interface VpPhotosStatus {
  on: boolean;
  feedOn: boolean;
  url: string | null;
  urlProblem: string | null;
  summary: {
    sentDeliveries: number;
    sentPhotos: number;
    waitingDeliveries: number;
    waitingPhotos: number;
    refusedDeliveries: number;
    lastSentAt: string | null;
    notes: VpPhotosProblem[];
  };
  canManage: boolean;
}

export const VP_PHOTOS_TITLE = "2990 delivery photos";
export const VP_PHOTOS_ABOUT =
  "Sofas delivered to a customer's home and the photos the driver took, for Marketing to choose from in the Venture Portal. Checked every five minutes.";
export const VP_PHOTOS_ASK =
  "Photos go as they are. They can show the inside of a home, people, and sometimes an address printed by a camera app. Turn on only when the Venture Portal is ready to receive them.";

const many = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;
const amount = (deliveries: number, photos: number): string =>
  many(deliveries, "delivery", "deliveries") + (photos ? ` with ${many(photos, "photo", "photos")}` : "");

/** Where the delivery photos stand, in an operator's words. */
export function vpPhotosState(s: VpPhotosStatus): { tone: VpTone; headline: string; detail: string | null } {
  const { sentDeliveries, sentPhotos, waitingDeliveries, waitingPhotos, refusedDeliveries, lastSentAt } = s.summary;
  const held = `The portal holds ${amount(sentDeliveries, sentPhotos)}.`;
  const last = lastSentAt ? `${held} Last sent ${fmtDateTime(lastSentAt)}.` : null;
  const ready = waitingDeliveries ? `${amount(waitingDeliveries, waitingPhotos)} would be sent.` : null;
  if (!s.on) return { tone: "off", headline: "Off. Nothing is sent", detail: [ready, last].filter(Boolean).join(" ") || null };
  if (!s.feedOn) return { tone: "bad", headline: "On, but the whole feed is off for 2990", detail: "Nothing is sent until the feed is on again, at the top of this page." };
  if (!s.url) return { tone: "bad", headline: "On, but there is no address to send to", detail: s.urlProblem ?? "The receiver address is still empty." };
  if (refusedDeliveries) return { tone: "bad", headline: `${many(refusedDeliveries, "delivery was", "deliveries were")} refused by the portal`, detail: last };
  if (waitingDeliveries) return { tone: "wait", headline: `${amount(waitingDeliveries, waitingPhotos)} waiting to be sent`, detail: last };
  if (!sentDeliveries) return { tone: "wait", headline: "On. No delivered 2990 sofa with a photo was found", detail: null };
  return { tone: "good", headline: "On. No delivery is waiting", detail: last ?? held };
}

/** What one listed delivery needs; `sending` is whether anything leaves at the moment. */
export function vpPhotosProblemLine(p: VpPhotosProblem, sending: boolean): string {
  if (p.outcome === "failed") return `Refused: ${p.note}. It goes again when the delivery changes, or with Send again.`;
  if (p.outcome === "retry") return `Not finished: ${p.note}. ${sending ? "It is tried again on its own." : "It goes on once sending is on."}`;
  return `Sent, but: ${p.note}.`;
}

/** The card's data and its writes, for both surfaces. A refusal is always shown. */
export function useVpPhotos() {
  const status = useQuery<VpPhotosStatus>(VP_PHOTOS_PATH, () => api.get<VpPhotosStatus>(VP_PHOTOS_PATH), [], { staleTime: 15_000, keepPreviousData: true });
  const { reload } = status;
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<VpNote | null>(null);

  const run = useCallback(async (key: string, call: () => Promise<unknown>, said: VpNote) => {
    setBusy(key);
    setNote(null);
    try {
      await call();
      setNote(said);
      reload();
    } catch (e) {
      setNote({ tone: "bad", text: `Not saved: ${(e as { message?: string } | undefined)?.message ?? String(e)}` });
    } finally {
      setBusy(null);
      setAsking(false);
    }
  }, [reload]);

  const data = status.data && "summary" in status.data ? status.data : null;
  const feedOn = data?.feedOn ?? false;
  const sending = feedOn && (data?.on ?? false);
  const turn = useCallback((on: boolean) => run("switch", () => api.put(`${VP_PHOTOS_PATH}/switch`, { on }), !on
    ? { tone: "off", text: "Off. Sending stops within half a minute. What the portal already holds stays there." }
    : feedOn
      ? { tone: "good", text: "On. The first deliveries leave within five minutes." }
      : { tone: "wait", text: "On. Nothing leaves until the whole feed is on for 2990." }), [run, feedOn]);

  const resend = useCallback((p: VpPhotosProblem) => run(`row:${p.deliveryId}`, () => api.post(`${VP_PHOTOS_PATH}/${p.deliveryId}/resend`, {}), sending
    ? { tone: "good", text: `${p.doNo} will be sent again within five minutes.` }
    : { tone: "off", text: `${p.doNo} will be sent again once sending is on.` }), [run, sending]);

  const problem = data || status.loading ? null : status.error ?? "no answer";
  return { data, sending, problem, reload, busy, asking, setAsking, note, turn, resend };
}
