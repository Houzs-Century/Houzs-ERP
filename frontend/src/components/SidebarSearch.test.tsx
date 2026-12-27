import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ can: (_: string): boolean => true }));

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({
    user: { id: 1, name: "Test User", email: "test@example.com", role_name: "Owner", project_finance_viewer: true },
    can: (p: string) => auth.can(p),
    pageAccess: () => (auth.can("*") ? "full" : "none"),
    logout: () => {},
  }),
}));
vi.mock("../hooks/useAmendmentApprovals", () => ({ useApprovalBadgeCounts: () => ({}), BADGE_MEANING: {} }));
vi.mock("../hooks/useItSupportConnected", () => ({
  useItSupportConnected: () => false,
  withoutUnconnectedItSupport: <T,>(tabs: T[]) => tabs,
}));
vi.mock("./CompanyMark", () => ({ CompanyMark: () => null }));
vi.mock("./NotificationBell", () => ({ NotificationBell: () => null }));
vi.mock("./GlobalSearch", () => ({ GlobalSearchTrigger: () => null }));
vi.mock("./PresencePanel", () => ({ PresencePanel: () => null }));

import { NAV_TABS, Sidebar } from "./Sidebar";
import { findInNav, groupsAbove, navPages } from "./navSearch";

function Where() {
  const { pathname, search } = useLocation();
  return <div data-testid="where">{pathname + search}</div>;
}
function App({ startCollapsed }: { startCollapsed: boolean }) {
  const [collapsed, setCollapsed] = useState(startCollapsed);
  return (
    <MemoryRouter initialEntries={["/profile"]}>
      <Sidebar collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />
      <Where />
    </MemoryRouter>
  );
}
const box = () => screen.getByRole<HTMLInputElement>("searchbox", { name: "Find a page" });
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const where = () => screen.getByTestId("where").textContent;

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  localStorage.clear();
  auth.can = () => true;
});

describe("sidebar search", () => {
  it("shows only the pages that match, and the whole menu again when cleared", () => {
    render(<App startCollapsed={false} />);
    type("stock take");
    expect(screen.getByRole("link", { name: "Stock Take" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Suppliers" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(box().value).toBe("");
    expect(screen.getByRole("link", { name: "Suppliers" })).toBeTruthy();
  });

  it("opens the picked page from the keyboard, then empties the box", () => {
    render(<App startCollapsed={false} />);
    type("stock take");
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(document.getElementById("sidebar-search-pick")!.textContent).toBe("Stock Take Approvals");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(where()).toBe("/scm/stock-take-approvals");
    expect(box().value).toBe("");
  });

  it("opens a clicked page, and Escape clears", () => {
    render(<App startCollapsed={false} />);
    type("racks");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(box().value).toBe("");
    type("racks");
    fireEvent.click(screen.getByRole("link", { name: "Racks & Bins" }));
    expect(where()).toBe("/scm/warehouses/racks");
    expect(box().value).toBe("");
  });

  it("says so when nothing matches, and Enter goes nowhere", () => {
    render(<App startCollapsed={false} />);
    type("zzz");
    expect(screen.getByRole("status").textContent).toBe('No page called "zzz". Try another word.');
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(where()).toBe("/profile");
  });

  it("never offers a page this person may not open", () => {
    auth.can = () => false;
    render(<App startCollapsed={false} />);
    type("chart of accounts");
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("opens the narrow rail and puts the cursor in the box", () => {
    render(<App startCollapsed />);
    fireEvent.click(screen.getByRole("button", { name: "Find a page" }));
    expect(document.activeElement).toBe(box());
  });
});

describe("findInNav", () => {
  const pages = (typed: string) => navPages(findInNav(NAV_TABS, typed), (t) => t.children?.[0]?.to);

  it("matches a group's name together with a page's, in any order and case", () => {
    expect(pages("RACK warehouse")).toEqual(["/scm/warehouses/racks"]);
  });

  it("finds a single finance report behind the one Reports entry", () => {
    expect(pages("forecast")).toContain("/scm/forecast");
  });

  it("offers a page once even when two groups list it", () => {
    const found = pages("sales orders");
    expect(new Set(found).size).toBe(found.length);
  });

  it("returns the menu untouched for a blank search", () => {
    expect(findInNav(NAV_TABS, "  ")).toEqual(NAV_TABS);
  });

  it("names every group to open for a page, stopping at the Reports entry", () => {
    expect(groupsAbove(NAV_TABS, "/scm/delivery-zones")).toEqual(["scm", "scm-transportation", "scm-transportation-maintenance"]);
    expect(groupsAbove(NAV_TABS, "/scm/forecast")).toEqual(["scm-finance"]);
  });
});
