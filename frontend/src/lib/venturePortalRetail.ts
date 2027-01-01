import { useCallback, useState } from "react";
import { api } from "../api/client";
import { fmtDateTime } from "../../../shared/src/vendor/shared/format";
import type { VpNote, VpStatus, VpVerdict } from "./venturePortalFeed";

export const VP_RETAIL_SEND_PATH = "/api/scm/venture-portal-feed/retail/send";

/** The last delivery of one company's price list, as GET /status answers it. */
export interface VpRetailRow {
  company_id: number;
  delivered_at: string | null;
  portal_result: unknown;
  last_outcome: "sent" | "failed" | "retry" | null;
  last_error: string | null;
}

export interface VpRetailStatus {
  urlProblem: string | null;
  companies: VpRetailRow[];
}

/** What POST /retail/send answers. */
export interface VpRetailSendResult {
  skipped?: string;
  companies: { companyId: number; action: string; note: string | null }[];
}

export const VP_RETAIL_TITLE = "2990 price list";
export const VP_RETAIL_ABOUT =
  "What 2990's Home charges, for the portal's 2990 Sales page and its AI agent. Selling prices only. A changed price goes out by itself within five minutes.";

const COUNTED: ReadonlyArray<[key: string, name: string]> = [
  ["products", "products"],
  ["combos", "sofa sets"],
  ["fabrics", "fabrics"],
  ["promotions", "promotions"],
];

/** What the portal said it kept: "717 products, 113 sofa sets, 192 fabrics". */
export function vpRetailKeptLine(row: VpRetailRow): string {
  const kept = (row.portal_result ?? {}) as Record<string, unknown>;
  return COUNTED.filter(([key]) => typeof kept[key] === "number")
    .map(([key, name]) => `${Number(kept[key]).toLocaleString("en")} ${name}`)
    .join(", ");
}

/** Where the price list stands, in an operator's words. */
export function vpRetailState(s: VpStatus): VpVerdict & { technical: string | null } {
  const row = s.retail.companies.at(0);
  const technical = s.retail.urlProblem ?? row?.last_error ?? null;
  if (!s.feed.enabled) return { tone: "off", headline: "Off, like the rest of the feed", detail: "", technical: null };
  if (s.retail.urlProblem) {
    return { tone: "bad", headline: "Not sent: the receiver address is not the portal's", detail: "Correct it under Connection.", technical };
  }
  if (!row?.last_outcome) return { tone: "wait", headline: "Not sent yet", detail: "It goes out within five minutes.", technical };
  const last = row.delivered_at ? `Last delivered ${fmtDateTime(row.delivered_at)}.` : "Never delivered so far.";
  if (row.last_outcome === "sent" && row.last_error) {
    return { tone: "wait", headline: "Delivered, but the portal did not keep everything", detail: `${last} Whoever looks after the portal has to see the line below.`, technical };
  }
  if (row.last_outcome === "sent") {
    return { tone: "good", headline: row.delivered_at ? `Delivered ${fmtDateTime(row.delivered_at)}` : "Delivered", detail: vpRetailKeptLine(row), technical };
  }
  if (row.last_outcome === "retry") {
    return { tone: "wait", headline: "Not taken by the portal yet. It is tried again every five minutes", detail: last, technical };
  }
  return { tone: "bad", headline: "The portal refused the price list", detail: `${last} It goes again when a price changes, or with the button below.`, technical };
}

/** What the button says it did. */
export function vpRetailSendNote(r: VpRetailSendResult): VpNote {
  if (r.skipped === "feed_off") return { tone: "off", text: "The feed is off, so nothing was sent." };
  if (r.skipped === "not_configured") return { tone: "wait", text: "The receiver address or the access key is still empty." };
  if (r.skipped) return { tone: "bad", text: `Not sent: ${r.skipped}` };
  const mine = r.companies.at(0);
  if (!mine) return { tone: "wait", text: "No company in this feed has a price list. 2990 has to be one of the companies above." };
  if (mine.action === "sent" && mine.note) return { tone: "wait", text: `Delivered, but not everything was kept: ${mine.note}` };
  if (mine.action === "sent") return { tone: "good", text: "Delivered. The portal holds today's price list." };
  if (mine.action === "retry") return { tone: "wait", text: `Not taken by the portal yet: ${mine.note ?? "no answer"}` };
  return { tone: "bad", text: `Not sent: ${mine.note ?? mine.action}` };
}

/** The one write on the price list card, for both surfaces. A refusal is always shown. */
export function useVpRetailSend(onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<VpNote | null>(null);
  const send = useCallback(async () => {
    setBusy(true);
    setNote(null);
    try {
      setNote(vpRetailSendNote(await api.post<VpRetailSendResult>(VP_RETAIL_SEND_PATH, {})));
      onChanged();
    } catch (e) {
      setNote({ tone: "bad", text: `Not sent: ${(e as { message?: string } | undefined)?.message ?? String(e)}` });
    } finally {
      setBusy(false);
    }
  }, [onChanged]);
  return { busy, note, send };
}
