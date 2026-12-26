import type { NotificationItem } from "../hooks/useNotifications";
import { parseDate, relativeTime } from "../lib/utils";
import { CATEGORY_META, categoryOf, requiresAcknowledgement } from "./announcementCategory";
import { systemNoticeLink, type SystemNoticeLink } from "./systemNoticeLink";
import type { BannerAnnouncement } from "./useAnnouncementBanner";

export const TODO_ROWS = 5;
export const UPDATE_ROWS = 3;
export const LATE_AFTER_DAYS = 3;

export type NoticeRow = {
  key: string;
  kind: "announcement" | "system" | "project";
  label: string;
  labelCls: string | null;
  title: string;
  fullTitle: string;
  detail: string;
  at: string | null;
  when: string;
  late: boolean;
  unread: boolean;
  notice: BannerAnnouncement | null;
  link: SystemNoticeLink | null;
  projectId: number | null;
};

export type NoticeGroups = { todo: NoticeRow[]; updates: NoticeRow[]; otherProjects: number; newUpdates: number };

const DAY_MS = 86_400_000;
const tagOf = (source: string | null | undefined) => String(source ?? "").split(":")[0];

const LABELS: Partial<Record<string, string>> = {
  pv_approval: "Payment voucher",
  tf_due: "Trade finance",
  scan: "Scan",
  service_case: "Service case",
  service_case_sla: "Service case",
  service_case_sla_digest: "Service case",
  so_amendment: "Sales order change",
  po_amendment: "Purchase order change",
  document_cancel: "Cancellation",
  payment_backdate: "Backdated payment",
  product_request: "Product request",
  delivery_problem: "Delivery problem",
  fleet_breakdown: "Lorry breakdown",
  sales_report_fair_mismatch: "Sales report",
  announcement_approval: "Announcement",
  ack_escalation: "Team",
  mail_ack: "Email",
  mail_ack_escalation: "Email",
  mail_bounce: "Email",
  mail_access: "Email",
  mail_center: "Email",
  hr_request: "HR",
  pos_alert: "Till",
  pos_summary: "Till",
  ai_brief: "Morning brief",
  ai_alert: "Alert",
  ai_connector: "AI Connector",
};

const HR_LABELS: Partial<Record<string, string>> = { leave: "Leave", punch: "Make-up punch", ot: "Overtime" };

export function systemLabel(source: string | null | undefined): string {
  const tag = tagOf(source);
  const hr = tag === "hr_request" ? HR_LABELS[String(source).split(":")[2]] : undefined;
  return hr ?? LABELS[tag] ?? "System";
}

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

/** The label already says what kind of notice it is, so the title drops the same words. */
export function shortTitle(n: { source?: string | null; title: string }): string {
  if (!waitsOnReader(n)) return n.title;
  const cancel = /^(.+) — cancellation needs (?:level-\d )?approval$/.exec(n.title);
  if (cancel) return `Cancel ${cancel[1]}`;
  return n.title
    .replace(/ — (?:backdated payment|product request) needs approval$/, "")
    .replace(/ needs (?:approval|Purchaser OK|confirmation)$/, "")
    .replace(/^(?:Leave|Make-up punch|Claim) to approve: |^Overtime to confirm: |^Approval needed: |^Trade finance to repay: /, "");
}

export function activityLine(a: NotificationItem): string {
  const who = a.user_name ? `${a.user_name}: ` : "";
  switch (a.action) {
    case "note":
      return `${who}${a.note || "…"}`;
    case "stage_change":
      return `${who}Stage ${a.from_value || "?"} → ${a.to_value || "?"}`;
    case "created":
      return `${who}Created the project`;
    case "checklist_status":
      return `${who}${a.note || "Updated checklist"}`;
    case "checklist_add":
      return `${who}Added a checklist item`;
    case "checklist_remove":
      return `${who}Removed a checklist item`;
    case "finance_edit":
      return `${who}Updated finance`;
    case "archived":
      return `${who}Archived the project`;
    case "restored":
      return `${who}Restored the project`;
    default:
      return `${who}${a.action}${a.note ? ` · ${a.note}` : ""}`;
  }
}

const timeOf = (at: string | null) => parseDate(at)?.getTime() ?? 0;

const isOverdue = (n: BannerAnnouncement) =>
  tagOf(n.source) === "service_case_sla" ? n.category === "WARNING" : /^Overdue acknowledgement: /.test(n.title);

function noticeRow(n: BannerAnnouncement, kind: "announcement" | "system", acked: boolean, now: number): NoticeRow & { todo: boolean } {
  const human = kind === "announcement";
  const todo = !acked && (human ? requiresAcknowledgement(n) : waitsOnReader(n));
  const at = timeOf(n.createdAt);
  const days = at > 0 ? Math.floor((now - at) / DAY_MS) : 0;
  const overdue = todo && !human && isOverdue(n);
  const waiting = todo && days >= LATE_AFTER_DAYS;
  const meta = CATEGORY_META[categoryOf(n)];
  const who = n.createdByName?.trim() ?? "";
  return {
    key: `${kind}-${n.id}`,
    kind,
    label: human ? meta.label : systemLabel(n.source),
    labelCls: human ? meta.pillCls : null,
    title: human ? n.title : shortTitle(n),
    fullTitle: n.title,
    detail: human ? who : n.body,
    at: n.createdAt,
    when: overdue ? "Overdue" : waiting ? `Waiting ${days} days` : relativeTime(n.createdAt),
    late: overdue || waiting,
    unread: !acked,
    notice: n,
    link: human ? null : systemNoticeLink(n.source),
    projectId: null,
    todo,
  };
}

function projectRows(feed: NotificationItem[], unreadByProject: Record<number, number>): NoticeRow[] {
  const latest = new Map<number, NotificationItem>();
  for (const item of feed) {
    const seen = latest.get(item.project_id);
    if (!seen || timeOf(item.created_at) > timeOf(seen.created_at)) latest.set(item.project_id, item);
  }
  return [...latest.values()].map((item) => {
    const n = unreadByProject[item.project_id] ?? feed.filter((x) => x.project_id === item.project_id).length;
    const name = item.project_name || item.project_code || "Project";
    return {
      key: `project-${item.project_id}`,
      kind: "project",
      label: "Project",
      labelCls: null,
      title: name,
      fullTitle: name,
      detail: n > 1 ? `${n} new updates · latest: ${activityLine(item)}` : activityLine(item),
      at: item.created_at,
      when: relativeTime(item.created_at),
      late: false,
      unread: true,
      notice: null,
      link: null,
      projectId: item.project_id,
    };
  });
}

/** One list for the bell, the Notifications page and the phone: what waits on the reader, and everything else. */
export function groupNotices(input: {
  announcements: BannerAnnouncement[];
  announcementAcks: ReadonlySet<string>;
  system: BannerAnnouncement[];
  systemAcks: ReadonlySet<string>;
  feed: NotificationItem[];
  unreadByProject: Record<number, number>;
  now: number;
}): NoticeGroups {
  const notices = [
    ...input.announcements.map((n) => noticeRow(n, "announcement", input.announcementAcks.has(n.id), input.now)),
    ...input.system.map((n) => noticeRow(n, "system", input.systemAcks.has(n.id), input.now)),
  ];
  const strip = ({ todo: _todo, ...row }: NoticeRow & { todo: boolean }): NoticeRow => row;
  const newestFirst = (a: NoticeRow, b: NoticeRow) => timeOf(b.at) - timeOf(a.at);
  const todo = notices.filter((r) => r.todo).map(strip).sort((a, b) =>
    a.late !== b.late ? (a.late ? -1 : 1) : a.late ? timeOf(a.at) - timeOf(b.at) : newestFirst(a, b));
  const projects = projectRows(input.feed, input.unreadByProject);
  const updates = [...notices.filter((r) => !r.todo).map(strip), ...projects].sort((a, b) =>
    a.unread !== b.unread ? (a.unread ? -1 : 1) : newestFirst(a, b));
  const shown = new Set(projects.map((p) => p.projectId));
  const otherProjects = Object.entries(input.unreadByProject).filter(([id, n]) => n > 0 && !shown.has(Number(id))).length;
  return { todo, updates, otherProjects, newUpdates: updates.filter((r) => r.unread).length + otherProjects };
}
