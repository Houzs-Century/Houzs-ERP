import { describe, expect, it } from "vitest";
import { NAV_TABS, type NavTab } from "./Sidebar";
import { collapsedEntryIsLit, collapsedEntryTo, makeNavFilter, navToIsActive, type NavFilterCtx } from "./navFilter";
import { REPORT_CATALOG, REPORT_NAV_MEMBERS } from "../pages/scm-v2/reports-catalog";
import type { AccessLevel, AuthUser } from "../types";


const reader = (access: Record<string, AccessLevel>, over: Partial<AuthUser> = {}): NavFilterCtx => {
  const user = {
    id: 7, email: "fin@example.test", name: "Fin", role_id: 2, role_name: "user", status: "active",
    permissions: [], position_name: "Accounts Executive", department_name: "Finance Department", ...over,
  } as AuthUser;
  const perms: readonly string[] = user.permissions;
  return {
    user,
    can: (p) => perms.includes(p),
    pageAccess: (page): AccessLevel => (page in access ? access[page] : "none"),
  };
};

const finance = (ctx: NavFilterCtx): NavTab | undefined =>
  NAV_TABS.map(makeNavFilter(ctx)).find((t) => t?.groupId === "scm-finance") ?? undefined;
const reportsOf = (ctx: NavFilterCtx): NavTab | undefined =>
  finance(ctx)?.children?.find((g) => g.groupId === "scm-finance-reports");
const at = (href: string) => {
  const [pathname, q] = href.split("?");
  return { pathname, search: q ? `?${q}` : "" };
};

describe("the sidebar's one Reports entry", () => {
  it("is a collapsed group whose members are the catalog's reports, each gated by its route's area (HC-0305)", () => {
    const raw = NAV_TABS.find((t) => t.groupId === "scm-finance")?.children?.find((g) => g.groupId === "scm-finance-reports");
    expect(raw).toMatchObject({ label: "Reports", collapsed: true, alsoActive: "/scm/accounting?in=reports" });
    expect(raw?.to, "a collapsed entry has no address of its own").toBeUndefined();
    expect(raw?.children).toBe(REPORT_NAV_MEMBERS);
    expect(REPORT_NAV_MEMBERS.map((m) => m.to).sort()).toEqual(
      REPORT_CATALOG.filter((r) => !r.inReports).map((r) => r.navTo).sort(),
    );
    const byTo = (to: string) => REPORT_NAV_MEMBERS.find((m) => m.to === to);
    expect(byTo("/scm/accounting?tab=departments")).toMatchObject({ anyPerm: ["*", "scm.access"], anyAccess: ["scm.finance.accounting"] });
    expect(byTo("/scm/accounting?tab=corrections")).toMatchObject({ anyAccess: ["scm.finance.accounting"] });
    expect(byTo("/reports/fair-report")).toMatchObject({
      requireFairReport: true, anyPerm: ["*", "scm.access"],
      anyAccess: ["scm.finance", "scm.finance.reports", "scm.finance.outstanding", "projects.finances"],
    });
    for (const to of ["/scm/forecast", "/scm/finance-dashboard"]) {
      expect(byTo(to)).toMatchObject({ anyPerm: ["*", "scm.access", "scm.payment_voucher.post"], anyAccess: ["scm.finance.accounting"] });
    }
  });

  it("shows for a reader the Accounting routes let in; not for one holding only the Reports or Forecast key", () => {
    const accounting = reportsOf(reader({ "scm.finance": "view", "scm.finance.accounting": "view" }));
    expect(accounting?.children?.map((m) => m.to)).toContain("/scm/accounting?tab=departments");
    expect(accounting?.children?.map((m) => m.to)).toContain("/scm/forecast");
    expect(accounting?.children?.map((m) => m.to)).not.toContain("/reports/fair-report");
    expect(reportsOf(reader({ "scm.finance": "view", "scm.finance.forecast": "view" })), "the route refuses them").toBeUndefined();
    expect(reportsOf(reader({ "scm.finance": "view", "scm.finance.reports": "view" })), "the route refuses them").toBeUndefined();
    const booksOnly = reader({ "scm.finance": "view", "scm.finance.books": "view" });
    expect(finance(booksOnly)?.children?.some((g) => g.label === "Books") ?? false).toBe(false);
  });

  it("opens the report opened last while the reader may open it, else the first they may open", () => {
    const members = reportsOf(reader({ "scm.finance": "view", "scm.finance.accounting": "view" }))?.children ?? [];
    expect(collapsedEntryTo(members, null)).toBe("/scm/accounting?tab=departments");
    expect(collapsedEntryTo(members, "/scm/accounting?tab=ar")).toBe("/scm/accounting?tab=ar");
    expect(collapsedEntryTo(members, "/reports/fair-report"), "not one this reader may open").toBe("/scm/accounting?tab=departments");
    expect(collapsedEntryTo([], "/scm/accounting?tab=ar")).toBeUndefined();
  });

  it("is lit on any member and on a Books page opened from the list, which then does not light Books", () => {
    const entry = NAV_TABS.find((t) => t.groupId === "scm-finance")?.children?.find((g) => g.groupId === "scm-finance-reports");
    if (!entry) throw new Error("no Reports entry");
    expect(collapsedEntryIsLit(entry, at("/scm/accounting?tab=bs&from=2026-10-01&to=2026-10-31"))).toBe(true);
    expect(collapsedEntryIsLit(entry, at("/scm/finance-dashboard"))).toBe(true);
    expect(collapsedEntryIsLit(entry, at("/reports/fair-report"))).toBe(true);
    expect(collapsedEntryIsLit(entry, at("/scm/accounting?tab=tb&in=reports"))).toBe(true);
    expect(collapsedEntryIsLit(entry, at("/scm/accounting?tab=tb"))).toBe(false);
    expect(collapsedEntryIsLit(entry, at("/scm/receipts"))).toBe(false);
    const books = NAV_TABS.find((t) => t.groupId === "scm-finance")?.children?.find((g) => g.label === "Books")?.children ?? [];
    const tb = books.find((t) => t.to === "/scm/accounting?tab=tb");
    expect(tb?.notWithParam).toBe("in");
    expect(navToIsActive(tb?.to ?? "", at("/scm/accounting?tab=tb"), tb?.end, tb?.notWithParam)).toBe(true);
    expect(navToIsActive(tb?.to ?? "", at("/scm/accounting?tab=tb&in=reports"), tb?.end, tb?.notWithParam)).toBe(false);
  });
});
