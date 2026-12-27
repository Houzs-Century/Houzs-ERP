import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { NotificationItem } from "../hooks/useNotifications";
import { waitsOnReader } from "./noticeTodo";
import { groupNotices, shortTitle, systemLabel } from "./notificationGroups";
import type { BannerAnnouncement } from "./useAnnouncementBanner";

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
