import { describe, expect, it } from "vitest";
import { approvalLink, hrRequestNotice, inItsCompany, opensElsewhere, systemNoticeLink } from "./systemNoticeLink";

describe("systemNoticeLink", () => {
  it("a reminder about one voucher opens that voucher", () => {
    expect(systemNoticeLink("pv_approval:1:8f0c3a2e-1b2c-4d5e-9f00-1234567890ab")).toEqual({
      to: "/scm/payment-vouchers/8f0c3a2e-1b2c-4d5e-9f00-1234567890ab",
      companyId: 1,
    });
  });

  it("a reminder about several opens the checked vouchers", () => {
    expect(systemNoticeLink("pv_approval:2")).toEqual({ to: "/scm/payment-vouchers?status=CHECKED", companyId: 2 });
    expect(systemNoticeLink("pv_approval:2::pv-1,pv-2")).toEqual({ to: "/scm/payment-vouchers?status=CHECKED", companyId: 2 });
  });

  it("a trade finance repayment reminder opens a new payment voucher in its company", () => {
    expect(systemNoticeLink("tf_due:1")).toEqual({ to: "/scm/payment-vouchers/new", companyId: 1 });
    expect(inItsCompany(systemNoticeLink("tf_due:2")!)).toBe("/scm/payment-vouchers/new?company=2");
  });

  it("the morning brief notice opens the brief", () => {
    expect(systemNoticeLink("ai_brief")).toEqual({ to: "/ai-connector?brief=1", companyId: null });
  });

  it("a failed email opens that email, a sales report notice its project", () => {
    expect(systemNoticeLink("mail_bounce:1:th-1")).toEqual({ to: "/mail-center/th-1", companyId: 1 });
    expect(systemNoticeLink("sales_report_fair_mismatch:1:12")).toEqual({ to: "/projects/12", companyId: 1 });
    expect(systemNoticeLink("sales_report_fair_mismatch:1:x")).toBeNull();
    expect(systemNoticeLink("mail_bounce")).toBeNull();
  });

  it("every other notice carries no place, and a mangled id opens nothing", () => {
    expect(systemNoticeLink("service_case")).toBeNull();
    expect(systemNoticeLink("pos_alert:42")).toBeNull();
    expect(systemNoticeLink(null)).toBeNull();
    expect(systemNoticeLink("pv_approval:1:../../admin")).toBeNull();
  });

  it("another company's voucher opens in a new window on that company", () => {
    const one = systemNoticeLink("pv_approval:2:pv-9")!;
    expect(opensElsewhere(one, 1)).toBe(true);
    expect(opensElsewhere(one, 2)).toBe(false);
    expect(opensElsewhere(one, null)).toBe(false);
    expect(inItsCompany(one)).toBe("/scm/payment-vouchers/pv-9?company=2");
    expect(inItsCompany(systemNoticeLink("pv_approval:2")!)).toBe("/scm/payment-vouchers?status=CHECKED&company=2");
  });
});

describe("a leave, make-up punch or overtime notice", () => {
  it("opens the request itself for who decides it", () => {
    expect(systemNoticeLink("hr_request:1:leave:do:41:2027-01")).toEqual({ to: "/hr/employees?tab=leave&request=41", companyId: 1 });
    expect(systemNoticeLink("hr_request:1:punch:do:7:2027-01")).toEqual({ to: "/hr/employees?tab=punch-fix&request=7", companyId: 1 });
    expect(systemNoticeLink("hr_request:2:ot:do:9:2027-02")).toEqual({ to: "/hr/employees?tab=ot-requests&period=2027-02&request=9", companyId: 2 });
  });

  it("opens the filer's own list for the answer, which needs no HR right", () => {
    expect(systemNoticeLink("hr_request:1:ot:mine:9:2027-02")).toEqual({ to: "/my-requests?kind=ot&request=9", companyId: 1 });
  });

  it("is plain text when it does not name a request", () => {
    expect(systemNoticeLink("hr_request")).toBeNull();
    expect(systemNoticeLink("hr_request:1:pay:do:1:2027-01")).toBeNull();
    expect(hrRequestNotice("hr_request:1:leave:do:x:2027-01")).toBeNull();
  });
});

describe("approvalLink", () => {
  const a = { state: "waiting", by: null, byMe: false, at: null, companyId: 2, docId: "d-1", docNo: null } as const;
  it.each([
    ["so", "/scm/amendments/d-1"],
    ["po", "/scm/po-amendments/d-1"],
    ["cancel", "/scm/cancel-requests?request=d-1"],
    ["backdate", "/scm/payment-backdate-requests?request=d-1"],
    ["product", "/scm/product-requests?request=d-1"],
  ] as const)("%s opens its own page or row", (kind, to) => {
    expect(approvalLink({ ...a, kind })).toEqual({ to, companyId: 2 });
  });
  it.each([
    ["post", "/announcements?view=manage&id=d-1", null], ["team", "/announcements?view=manage&id=d-1", null], ["case", "/assr/d-1", null],
    ["problem", "/scm/driver-problems?problem=d-1", 2], ["breakdown", "/fleet-health/d-1", null], ["mail", "/mail-center/d-1", 2],
    ["ai", "/ai-connector?request=d-1", null],
  ] as const)("%s opens where it is handled", (kind, to, companyId) => {
    expect(approvalLink({ ...a, kind })).toEqual({ to, companyId });
  });
  it("several late cases open the case list, and an email with no readable copy opens the inbox", () => {
    expect(approvalLink({ ...a, kind: "case", docId: null })?.to).toBe("/assr?view=cases");
    expect(approvalLink({ ...a, kind: "mail", docId: null })?.to).toBe("/mail-center");
    expect(approvalLink({ ...a, kind: "tf", docId: null })).toBeNull();
  });
  it("a decided request is looked up among all of them", () => {
    expect(approvalLink({ ...a, kind: "cancel", state: "approved" })?.to).toBe("/scm/cancel-requests?request=d-1&scope=all");
  });
  it("leaves vouchers and HR requests to their source", () => {
    expect(approvalLink({ ...a, kind: "pv" })).toBeNull();
    expect(approvalLink({ ...a, kind: "hr" })).toBeNull();
    expect(approvalLink(null)).toBeNull();
  });
});
