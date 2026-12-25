import type { Query, QueryKey } from "@tanstack/react-query";
import * as badges from "../hooks/useAmendmentApprovals";
import { ANNOUNCEMENT_FEED_KEY } from "../components/useAnnouncementBanner";
import { buildQueryKey } from "../hooks/useQuery";
import { TRANSFERS_AWAITING_DELIVERY_KEY } from "../vendor/scm/lib/stock-queries";

const background = (): ReadonlyArray<QueryKey> => [
  badges.AMENDMENT_APPROVALS_KEY,
  badges.PO_AMENDMENT_APPROVALS_KEY,
  badges.PAYMENT_BACKDATE_APPROVALS_KEY,
  badges.PAYMENT_REQUESTS_WAITING_KEY,
  badges.IT_SUPPORT_UNREAD_KEY,
  badges.FAIR_LINKS_TO_SETTLE_KEY,
  badges.FINANCE_TODO_COUNT_KEY,
  badges.PRODUCT_REQUEST_APPROVALS_KEY,
  badges.MEETINGS_UNREAD_KEY,
  badges.BADGE_COUNTS_KEY,
  ANNOUNCEMENT_FEED_KEY,
  ["pending-reminder"],
  buildQueryKey("/api/branding"),
  buildQueryKey("/api/it-support/status"),
  TRANSFERS_AWAITING_DELIVERY_KEY,
];

const SAID_BY_ANSWER = new Set([401, 403, 404]);

const startsWith = (key: QueryKey, prefix: QueryKey) => prefix.every((part, i) => key[i] === part);

export function failedForThisPage(q: Query): boolean {
  if (q.state.status !== "error" || q.getObserversCount() === 0) return false;
  const status = (q.state.error as { status?: unknown } | null)?.status;
  if (typeof status === "number" && SAID_BY_ANSWER.has(status)) return false;
  return !background().some((prefix) => startsWith(q.queryKey, prefix));
}

export const PAGE_ALREADY_SAYS = /could ?n[o'’]t (be )?(load|read|reach)|did not load|failed to load|not be loaded|unable to load/i;
