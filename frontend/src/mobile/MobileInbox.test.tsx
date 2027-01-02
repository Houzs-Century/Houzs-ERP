import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { groupNotices } from "../components/notificationGroups";
import type { BannerAnnouncement, NoticeApproval } from "../components/useAnnouncementBanner";
import { MobileInbox } from "./MobileInbox";

const { state, markRead } = vi.hoisted(() => ({ state: { system: [] as unknown[] }, markRead: vi.fn() }));

vi.mock("../hooks/useNotificationGroups", () => ({
  useNotificationGroups: () => ({
    ...groupNotices({ announcements: [], announcementAcks: new Set(), system: state.system as BannerAnnouncement[], systemAcks: new Set(["a"]), feed: [], unreadByProject: {}, now: Date.now() }),
    loading: false, loadFailed: false, actionError: null, markingUpdates: false, markRead, markUpdatesRead: vi.fn(), reload: vi.fn(),
  }),
}));

const approval = (state: NoticeApproval["state"], by: string | null): NoticeApproval =>
  ({ kind: "backdate", state, by, byMe: false, at: null, companyId: 1, docId: "r-1", docNo: "ZZTEST-SO-1" });
const ask = (a: NoticeApproval) =>
  ({ id: "a", title: "ZZTEST-SO-1 — backdated payment needs approval", body: "b", createdAt: new Date().toISOString(), remindedAt: null, category: "GENERAL", source: "payment_backdate", approval: a });

function show(a: NoticeApproval) {
  state.system = [ask(a)];
  const onOpenApproval = vi.fn();
  render(<MobileInbox onBack={vi.fn()} onOpenProject={vi.fn()} onOpenAnnouncement={vi.fn()} onOpenHrRequest={vi.fn()} onOpenApproval={onOpenApproval} />);
  return onOpenApproval;
}

describe("MobileInbox approvals", () => {
  afterEach(cleanup);

  it("Open goes to the request and keeps it in To do", () => {
    const open = show(approval("waiting", null));
    expect(screen.getByText("You opened this. Not decided yet.")).toBeTruthy();
    expect(screen.getByText("ZZTEST-SO-1 needs approval")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Open: / }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ docId: "r-1" }), { to: "/scm/payment-backdate-requests?request=r-1", companyId: 1 });
  });

  it("a sales report notice opens its project and is cleared only by Mark read", () => {
    state.system = [{ id: "r", title: "ZZTEST Fair: 2 sales orders are under another event", body: "b", createdAt: new Date().toISOString(), remindedAt: null, category: "WARNING", source: "sales_report_fair_mismatch:1:12" }];
    markRead.mockClear();
    const open = vi.fn();
    render(<MobileInbox onBack={vi.fn()} onOpenProject={vi.fn()} onOpenAnnouncement={vi.fn()} onOpenHrRequest={vi.fn()} onOpenApproval={open} />);
    fireEvent.click(screen.getByRole("button", { name: /^Open: / }));
    expect(open).toHaveBeenCalledWith(null, { to: "/projects/12", companyId: 1 });
    expect(markRead).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Mark read: / }));
    expect(markRead).toHaveBeenCalledTimes(1);
  });

  it("a decided request shows who decided it", () => {
    show(approval("approved", "ZZTEST Ben"));
    expect(screen.getByText("Nothing to do")).toBeTruthy();
    expect(screen.getByText("Approved by ZZTEST Ben")).toBeTruthy();
  });
});
