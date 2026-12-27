import { requiresAcknowledgement } from "./announcementCategory";
import type { BannerAnnouncement } from "./useAnnouncementBanner";

export const tagOf = (source: string | null | undefined) => String(source ?? "").split(":")[0];

const ALWAYS_TODO: ReadonlySet<string> = new Set([
  "pv_approval",
  "tf_due",
  "product_request",
  "service_case_sla",
  "delivery_problem",
  "fleet_breakdown",
  "sales_report_fair_mismatch",
  "ack_escalation",
  "mail_ack",
  "mail_ack_escalation",
  "mail_bounce",
]);

const TODO_BY_TITLE: Partial<Record<string, RegExp>> = {
  so_amendment: / needs (approval|Purchaser OK)$/,
  po_amendment: / needs confirmation$/,
  document_cancel: / needs (level-\d )?approval$/,
  payment_backdate: / needs approval$/,
  announcement_approval: /^Approval needed: /,
  ai_connector: / asked to use the AI Connector$/,
};

/** Does this machine notice wait on its reader, or only tell them something? */
export function waitsOnReader(n: { source?: string | null; title: string }): boolean {
  const tag = tagOf(n.source);
  if (tag === "hr_request") return String(n.source).split(":")[3] === "do";
  return ALWAYS_TODO.has(tag) || (TODO_BY_TITLE[tag]?.test(n.title) ?? false);
}

/** An approval is To do until its document is decided; a post that must be acknowledged, or another machine notice that waits on the reader, until they confirm it. */
export const isTodo = (n: BannerAnnouncement, kind: "announcement" | "system", acked: boolean): boolean =>
  n.approval ? n.approval.state === "waiting" : !acked && (kind === "announcement" ? requiresAcknowledgement(n) : waitsOnReader(n));

export const hasWaitingApproval = (feed: { data?: BannerAnnouncement[] } | undefined): boolean =>
  feed?.data?.some((n) => n.approval?.state === "waiting") ?? false;
