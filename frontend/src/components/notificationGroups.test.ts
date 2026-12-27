import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { NotificationItem } from "../hooks/useNotifications";
import { waitsOnReader } from "./noticeTodo";
import { groupNotices, shortTitle, systemLabel } from "./notificationGroups";
import type { BannerAnnouncement, NoticeApproval } from "./useAnnouncementBanner";

const NOW = Date.parse("2026-12-27T04:00:00Z");
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

const notice = (over: Partial<BannerAnnouncement> & { id: string; title: string }): BannerAnnouncement =>
  ({ body: "", createdAt: ago(0), remindedAt: null, source: null, category: "GENERAL", ...over }) as BannerAnnouncement;

const activity = (id: number, project: number, at: string): NotificationItem => ({
  id, project_id: project, project_code: null, project_name: `ZZTEST Fair ${project}`, brand: null, action: "note",
  from_value: null, to_value: null, note: `note ${id}`, user_id: null, user_name: null, user_email: null,
  user_profile_pic_r2_key: null, created_at: at,
});

const group = (over: Partial<Parameters<typeof groupNotices>[0]>) =>
  groupNotices({ announcements: [], announcementAcks: new Set(), system: [], systemAcks: new Set(), feed: [], unreadByProject: {}, now: NOW, ...over });

describe("waitsOnReader", () => {
  it.each([
    ["so_amendment", "SO amendment ZZTEST-A014 needs approval"],
    ["so_amendment", "SO amendment ZZTEST-A014 needs Purchaser OK"],
    ["po_amendment", "PO amendment ZZTEST-P014 needs confirmation"],
    ["document_cancel", "Sales Order ZZTEST-SO-1 — cancellation needs approval"],
    ["document_cancel", "Sales Order ZZTEST-SO-1 — cancellation needs level-2 approval"],
    ["payment_backdate", "ZZTEST-SO-1 — backdated payment needs approval"],
    ["announcement_approval", "Approval needed: ZZTEST notice"],
    ["ai_connector", "ZZTEST Mei asked to use the AI Connector"],
    ["pv_approval:1:pv-1", "ZZTEST Mei asks you to approve ZZPV-1"],
    ["tf_due:1", "Trade finance to repay: 2 payments"],
    ["hr_request:1:leave:do:41:2027-01", "Leave to approve: ZZTEST Ali"],
  ])("%s \"%s\" is To do", (source, title) => {
    expect(waitsOnReader({ source, title })).toBe(true);
  });

  it.each([
    ["so_amendment", "SO amendment ZZTEST-A014 approved"],
    ["document_cancel", "Sales Order ZZTEST-SO-1 — cancellation approved"],
    ["payment_backdate", "ZZTEST-SO-1 — backdated payment rejected"],
    ["announcement_approval", "Approved: ZZTEST notice"],
    ["hr_request:1:leave:mine:41:2027-01", "Leave approved"],
    ["service_case", "New service case ZZTEST-ASSR-1"],
    ["scan", "Sales order saved"],
    ["something_new", "Unknown needs approval"],
  ])("%s \"%s\" is an update", (source, title) => {
    expect(waitsOnReader({ source, title })).toBe(false);
  });
});

describe("the backend still writes the words waitsOnReader looks for", () => {
  it.each([
    ["amendmentNotify.ts", " needs approval`"],
    ["amendmentNotify.ts", " needs Purchaser OK`"],
    ["amendmentNotify.ts", " needs confirmation`"],
    ["cancelRequestNotify.ts", " — cancellation needs "],
    ["backdateRequestNotify.ts", " — backdated payment needs approval`"],
    ["announcementApproval.ts", "`Approval needed: "],
    ["../routes/mcpAdmin.ts", " asked to use the AI Connector`"],
  ])("%s", (file, words) => {
    expect(readFileSync(resolve(process.cwd(), "../backend/src/services", file), "utf8")).toContain(words);
  });
});

describe("labels and titles", () => {
  it("names the kind of request and drops the same words from the title", () => {
    expect(systemLabel("document_cancel")).toBe("Cancellation");
    expect(systemLabel("hr_request:1:ot:do:4:2027-01")).toBe("Overtime");
    expect(systemLabel("something_new")).toBe("System");
    expect(shortTitle({ source: "document_cancel", title: "Sales Order ZZTEST-SO-1 — cancellation needs level-1 approval" })).toBe("Cancel Sales Order ZZTEST-SO-1");
    expect(shortTitle({ source: "hr_request:1:leave:do:4:2027-01", title: "Leave to approve: ZZTEST Ali" })).toBe("ZZTEST Ali");
  });

  it("keeps the title of an update as written", () => {
    expect(shortTitle({ source: "so_amendment", title: "SO amendment ZZTEST-A1 approved" })).toBe("SO amendment ZZTEST-A1 approved");
  });
});

describe("groupNotices", () => {
  it("puts late requests first, oldest on top, then the newest", () => {
    const { todo } = group({ system: [
      notice({ id: "new", title: "A needs approval", source: "so_amendment", createdAt: ago(0) }),
      notice({ id: "old", title: "B needs approval", source: "so_amendment", createdAt: ago(4) }),
      notice({ id: "older", title: "C needs approval", source: "so_amendment", createdAt: ago(6) }),
    ] });
    expect(todo.map((r) => r.notice?.id)).toEqual(["older", "old", "new"]);
    expect(todo.map((r) => r.late)).toEqual([true, true, false]);
    expect(todo[1].when).toBe("Waiting 4 days");
  });

  it("moves a confirmed notice to Updates as read", () => {
    const must = notice({ id: "m", title: "ZZTEST stock take", category: "WARNING" });
    expect(group({ announcements: [must] }).todo).toHaveLength(1);
    const after = group({ announcements: [must], announcementAcks: new Set(["m"]) });
    expect(after.todo).toHaveLength(0);
    expect(after.updates[0]).toMatchObject({ unread: false, late: false });
    expect(after.newUpdates).toBe(0);
  });

  it("merges one project's activity into one row and counts projects outside the feed", () => {
    const g = group({
      feed: [activity(1, 7, ago(2)), activity(2, 7, ago(1)), activity(3, 8, ago(0))],
      unreadByProject: { 7: 4, 8: 1, 9: 2 },
    });
    expect(g.updates.map((r) => r.projectId)).toEqual([8, 7]);
    expect(g.updates[1].detail).toBe("4 new updates · latest: note 2");
    expect(g.otherProjects).toBe(1);
    expect(g.newUpdates).toBe(3);
  });
});

describe("an approval follows its document, not the click", () => {
  const ask = (state: NoticeApproval["state"], over: Partial<NoticeApproval> = {}) =>
    notice({ id: "a", title: "SO amendment ZZTEST-SO-1/A1 needs approval", body: "is waiting for price approval.", source: "so_amendment", createdAt: ago(5),
      approval: { kind: "so", state, by: null, byMe: false, at: null, companyId: 1, docId: "amd-1", docNo: "ZZTEST-SO-1", ...over } });
  const opened = new Set(["a"]);

  it("opened but not decided stays in To do and says so", () => {
    expect(group({ system: [ask("waiting")] }).todo[0]).toMatchObject({ status: null, late: true, link: { to: "/scm/amendments/amd-1", companyId: 1 } });
    const g = group({ system: [ask("waiting")], systemAcks: opened });
    expect(g.updates).toHaveLength(0);
    expect(g.todo[0].status).toBe("You opened this. Not decided yet.");
  });

  it("decided by someone else is a new update with their name, even if never opened", () => {
    const g = group({ system: [ask("approved", { by: "ZZTEST Ben", at: ago(1) })] });
    expect(g.todo).toHaveLength(0);
    expect(g.newUpdates).toBe(1);
    expect(g.updates[0]).toMatchObject({ status: "Approved by ZZTEST Ben", detail: "", late: false, at: ago(1) });
  });

  it("decided by the reader is an old update", () => {
    const g = group({ system: [ask("rejected", { by: "ZZTEST Mei", byMe: true, at: ago(0) })], systemAcks: opened });
    expect(g.newUpdates).toBe(0);
    expect(g.updates[0].status).toBe("Rejected by you");
  });

  it.each([["withdrawn", "Withdrawn"], ["moved", "Passed to another approver"], ["sent_back", "Sent back to draft"], ["handled", "Handled"]] as const)(
    "%s leaves To do", (state, words) => {
      const g = group({ system: [ask(state)] });
      expect(g.todo).toHaveLength(0);
      expect(g.updates[0].status).toBe(words);
    });

  it.each([
    ["case", "No longer overdue"], ["problem", "Handled by ZZTEST Ben"], ["breakdown", "Repair case closed"], ["tf", "Repayment voucher made"],
    ["mail", "Acknowledged by you"], ["team", "Everyone acknowledged"], ["pv", "All handled"],
  ] as const)("a finished %s says what was done", (kind, words) => {
    const by = kind === "problem" || kind === "mail" ? "ZZTEST Ben" : null;
    expect(group({ system: [ask("handled", { kind, by, byMe: kind === "mail" })] }).updates[0].status).toBe(words);
  });

  it("a thing nobody decides is not done yet, rather than not decided", () => {
    expect(group({ system: [ask("waiting", { kind: "breakdown" })], systemAcks: opened }).todo[0].status).toBe("You opened this. Not done yet.");
  });

  it("only a sales report notice keeps its own Mark read next to Open", () => {
    const report = notice({ id: "r", title: "ZZTEST Fair: 2 sales orders are under another event", source: "sales_report_fair_mismatch:1:12" });
    expect(group({ system: [report] }).todo[0]).toMatchObject({ openKeeps: true, link: { to: "/projects/12", companyId: 1 } });
    expect(group({ system: [report], systemAcks: new Set(["r"]) }).todo).toHaveLength(0);
    expect(group({ system: [ask("waiting")] }).todo[0].openKeeps).toBe(false);
  });
});
