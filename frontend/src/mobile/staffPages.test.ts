import { describe, expect, it } from "vitest";
import { NAV_TABS, type NavTab } from "../components/Sidebar";
import { findInMenu, staffPageGroups, staffPageTitle, withStaffPages } from "./staffPages";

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
