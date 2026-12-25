import { describe, expect, it } from "vitest";
import { NAV_TABS, type NavTab } from "../components/Sidebar";
import { findInMenu, menuForJob, overviewsFirst, staffPageGroups, staffPageTitle, withStaffPages } from "./staffPages";

const tree: NavTab[] = [
  { label: "Home", to: "/" },
  { label: "SCM", children: [
    { label: "Procurement", groupId: "scm-procurement", children: [
      { label: "Purchase Orders", to: "/scm/purchase-orders" },
      { label: "MRP", to: "/scm/mrp" },
    ] },
  ] },
] as unknown as NavTab[];
const phoneRows = [{ to: "/scm/purchase-orders", label: "Purchase Orders" }];

describe("the phone menu's computer pages", () => {
  it("lists what has no phone screen, under the phone's group name", () => {
    expect(staffPageGroups(tree, phoneRows)).toEqual([{ group: "Procurement & MRP", items: [{ to: "/scm/mrp", label: "MRP" }] }]);
  });

  it("adds them to the phone group of the same name, before System", () => {
    const merged = withStaffPages(
      [{ group: "Procurement & MRP", items: phoneRows }, { group: "System", items: [] }],
      [{ group: "Procurement & MRP", items: [{ to: "/scm/mrp", label: "MRP" }] }, { group: "Finance", items: [{ to: "/scm/accounting", label: "Accounting" }] }],
    );
    expect(merged.map((g) => g.group)).toEqual(["Procurement & MRP", "Finance", "System"]);
    expect(merged[0]!.items.map((i) => i.label)).toEqual(["Purchase Orders", "MRP"]);
  });

  it("offers every computer menu page that the phone lacks", () => {
    const offered = staffPageGroups(NAV_TABS, []).flatMap((g) => g.items.map((i) => i.to));
    expect(offered).toContain("/scm/mrp");
    expect(new Set(offered).size).toBe(offered.length);
  });

  it("shows two views of one page as one row", () => {
    const reports = [{ label: "Reports", groupId: "scm-finance-reports", children: [
      { label: "Department P&L", to: "/scm/accounting?tab=departments" },
      { label: "Department P&L", to: "/scm/accounting?tab=pnlviews" },
    ] }] as unknown as NavTab[];
    expect(staffPageGroups(reports, [])).toEqual([{ group: "Finance reports", items: [{ to: "/scm/accounting?tab=departments", label: "Department P&L" }] }]);
  });

  it("puts every overview this person may open together, first, and nowhere else", () => {
    const menu = overviewsFirst([
      { group: "Logistics", items: [{ to: "/scm/logistic-overview", label: "Logistic Overview" }, { to: "/scm/fleet", label: "Fleet" }] },
      { group: "Projects · PMS", items: [{ to: "/projects?view=finances", label: "Project Overview" }] },
    ]);
    expect(menu).toEqual([
      { group: "Overviews", items: [
        { to: "/overview", label: "My Overview" },
        { to: "/projects?view=finances", label: "Project Overview" },
        { to: "/scm/logistic-overview", label: "Logistic Overview" },
      ] },
      { group: "Logistics", items: [{ to: "/scm/fleet", label: "Fleet" }] },
    ]);
  });

  const crewMenu = [
    { group: "Attendance", items: [{ to: "/hr/punch", label: "Punch In / Out" }] },
    { group: "Logistics", items: [{ to: "/scm/fleet", label: "Fleet" }, { to: "/scm/delivery-planning-driver", label: "Last Mile Delivery (Driver)" }, { to: "/scm/logistic-overview", label: "Logistic Overview" }] },
  ];

  it("starts a driver's or warehouse person's menu with their own work and ends it with the overviews", () => {
    expect(menuForJob(crewMenu, { onTheRoad: true })).toEqual([
      { group: "My work", items: [{ to: "/hr/punch", label: "Punch In / Out" }, { to: "/scm/delivery-planning-driver", label: "Last Mile Delivery (Driver)" }] },
      { group: "Logistics", items: [{ to: "/scm/fleet", label: "Fleet" }] },
      { group: "Overviews", items: [{ to: "/overview", label: "My Overview" }, { to: "/scm/logistic-overview", label: "Logistic Overview" }] },
    ]);
    expect(menuForJob(crewMenu, { onTheRoad: false })[0].group).toBe("Overviews");
  });

  it("keeps the phone's own mileage screen in its group and opens Fleet Health as the computer page", () => {
    const menu = overviewsFirst([{ group: "Logistics", items: [{ to: "/fleet-health", label: "Fleet Mileage" }] }]);
    expect(menu).toEqual([
      { group: "Overviews", items: [{ to: "/overview", label: "My Overview" }, { to: "/fleet-health", label: "Fleet Health", fullPage: true }] },
      { group: "Logistics", items: [{ to: "/fleet-health", label: "Fleet Mileage" }] },
    ]);
  });

  it("finds by page or group words", () => {
    const groups = [{ group: "Finance", items: [{ to: "/a", label: "Bank Recon" }, { to: "/b", label: "Ledger" }] }];
    expect(findInMenu(groups, "bank fin")[0]!.items).toHaveLength(1);
    expect(findInMenu(groups, "zzz")).toEqual([]);
    expect(findInMenu(groups, " ")).toEqual(groups);
  });

  it("names the screen as the menu does, else as the page", () => {
    expect(staffPageTitle(tree, "/scm/mrp")).toBe("MRP");
    expect(staffPageTitle([], "/scm/mrp")).not.toBe("");
  });
});
