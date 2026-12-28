import { describe, it, expect } from "vitest";
import {
  mobileDestinationMatches,
  resolveMobileRoute,
  samePageOfAnother,
  type MobileDestination,
} from "./mobileRoute";
import { ROUTE_ALIASES } from "../lib/routeAliases";


const ALL: MobileDestination[] = [
  { to: "/scm/sales-orders", label: "Sales Orders" },
  { to: "/scm/sales-orders/maintenance", label: "SO Maintenance" },
  { to: "/scm/amendments", label: "Amendments" },
  { to: "/scm/delivery-orders", label: "Delivery Orders" },
  { to: "/scm/purchase-orders", label: "Purchase Orders" },
  { to: "/scm/purchase-invoices", label: "Purchase Invoices" },
  { to: "/projects", label: "Projects" },
  { to: "/team?tab=members", label: "Members" },
  { to: "/team?tab=departments", label: "Departments" },
];

describe("resolveMobileRoute", () => {
  it("keeps the app's landing on the default tab", () => {
    expect(resolveMobileRoute("/", ALL, ALL)).toEqual({ t: "home" });
    expect(resolveMobileRoute("", ALL, ALL)).toEqual({ t: "home" });
  });

  it("opens the Profile tab for /profile", () => {
    expect(resolveMobileRoute("/profile", ALL, ALL)).toEqual({ t: "tab", tab: "profile" });
  });

  it("opens the RIGHT screen for a path the mobile app implements", () => {
    expect(resolveMobileRoute("/scm/purchase-orders", ALL, ALL))
      .toEqual({ t: "menu", to: "/scm/purchase-orders", label: "Purchase Orders" });
    expect(resolveMobileRoute("/scm/purchase-invoices", ALL, ALL))
      .toEqual({ t: "menu", to: "/scm/purchase-invoices", label: "Purchase Invoices" });
    expect(resolveMobileRoute("/scm/delivery-orders", ALL, ALL))
      .toEqual({ t: "menu", to: "/scm/delivery-orders", label: "Delivery Orders" });
  });

  it("shows the computer page when there is no phone screen of its own", () => {
    expect(resolveMobileRoute("/scm/lorry-capacity", ALL, ALL))
      .toEqual({ t: "staff-page", to: "/scm/lorry-capacity" });
    expect(resolveMobileRoute("/scm/hr/settings", ALL, ALL))
      .toEqual({ t: "staff-page", to: "/scm/hr/settings" });
    expect(resolveMobileRoute("/nonsense", ALL, ALL))
      .toEqual({ t: "not-found", path: "/nonsense" });
    expect(resolveMobileRoute("/scm/purchase-orders/PO-2607-001", ALL, ALL))
      .toEqual({ t: "staff-page", to: "/scm/purchase-orders/PO-2607-001" });
  });

  it("locks a real destination the user's position may not open", () => {
    const visible = ALL.filter((d) => d.to !== "/scm/purchase-orders");
    expect(resolveMobileRoute("/scm/purchase-orders", visible, ALL))
      .toEqual({ t: "locked", label: "Purchase Orders" });
  });

  it("deep-links a single sales order, and never mistakes a flow for a doc", () => {
    expect(resolveMobileRoute("/scm/sales-orders/SO-2607-001", ALL, ALL))
      .toEqual({ t: "so-detail", docNo: "SO-2607-001" });
    expect(resolveMobileRoute("/scm/sales-orders/new", ALL, ALL))
      .toEqual({ t: "staff-page", to: "/scm/sales-orders/new" });
    expect(resolveMobileRoute("/scm/sales-orders/generate", ALL, ALL))
      .toEqual({ t: "staff-page", to: "/scm/sales-orders/generate" });
    expect(resolveMobileRoute("/scm/sales-orders/maintenance", ALL, ALL))
      .toEqual({ t: "menu", to: "/scm/sales-orders/maintenance", label: "SO Maintenance" });
    expect(resolveMobileRoute("/scm/sales-orders/new/guided", ALL, ALL))
      .toEqual({ t: "staff-page", to: "/scm/sales-orders/new/guided" });
  });

  it("gates the SO deep link on the SO list being visible", () => {
    const visible = ALL.filter((d) => d.to !== "/scm/sales-orders");
    expect(resolveMobileRoute("/scm/sales-orders/SO-2607-001", visible, ALL))
      .toEqual({ t: "locked", label: "Sales Orders" });
  });

  it("deep-links a single delivery order by its id, gated on the DO list", () => {
    const id = "0b8f6a52-3c1d-4e7a-9f20-1a2b3c4d5e6f";
    expect(resolveMobileRoute(`/scm/delivery-orders/${id}`, ALL, ALL)).toEqual({ t: "document", listTo: "/scm/delivery-orders", label: "Delivery Orders", id });
    expect(resolveMobileRoute(`/scm/delivery-orders/${id}`, ALL.filter((d) => d.to !== "/scm/delivery-orders"), ALL))
      .toEqual({ t: "locked", label: "Delivery Orders" });
  });

  it("opens one case or one project on the phone's own screen for whoever has that list, the computer page for others", () => {
    const withLists = [...ALL.filter((d) => d.to !== "/assr" && d.to !== "/projects"), { to: "/assr", label: "Service Case" }, { to: "/projects", label: "Projects" }];
    expect(resolveMobileRoute("/assr/42", withLists, withLists)).toEqual({ t: "record", list: "/assr", id: 42 });
    expect(resolveMobileRoute("/projects/7", withLists, withLists)).toEqual({ t: "record", list: "/projects", id: 7 });
    const without = withLists.filter((d) => d.to !== "/assr");
    expect(resolveMobileRoute("/assr/42", without, withLists)).toEqual({ t: "staff-page", to: "/assr/42" });
  });

  it("knows two records of one page from two different pages", () => {
    expect(samePageOfAnother("/assr/2", "/assr/3")).toBe(true);
    expect(samePageOfAnother("/scm/purchase-orders/0b6c1f0e-0000-4000-8000-000000000001", "/scm/purchase-orders/0b6c1f0e-0000-4000-8000-000000000002")).toBe(true);
    expect(samePageOfAnother("/assr/2", "/projects/2")).toBe(false);
    expect(samePageOfAnother("/assr", "/assr/2")).toBe(false);
  });

  it("uses Members as the default for a bare /team URL", () => {
    expect(resolveMobileRoute("/team", ALL, ALL))
      .toEqual({ t: "menu", to: "/team?tab=members", label: "Members" });
  });

  it("refreshes each Team bookmark into its exact tab", () => {
    expect(resolveMobileRoute("/team?tab=members", ALL, ALL))
      .toEqual({ t: "menu", to: "/team?tab=members", label: "Members" });
    expect(resolveMobileRoute("/team?tab=departments", ALL, ALL))
      .toEqual({ t: "menu", to: "/team?tab=departments", label: "Departments" });
  });

  it("never lets the Members path authorize another Team tab", () => {
    const membersOnly = ALL.filter((d) => d.to !== "/team?tab=departments");
    expect(resolveMobileRoute("/team?tab=departments", membersOnly, ALL))
      .toEqual({ t: "locked", label: "Departments" });

    expect(resolveMobileRoute("/team?tab=positions", membersOnly, ALL))
      .toEqual({ t: "staff-page", to: "/team?tab=positions" });
  });

  it("treats query-bearing Team destinations as separate identities", () => {
    expect(mobileDestinationMatches("/team?tab=members", "/team?tab=members")).toBe(true);
    expect(mobileDestinationMatches("/team?tab=members", "/team?tab=departments")).toBe(false);
    expect(mobileDestinationMatches("/team?tab=departments", "/team?tab=members")).toBe(false);
    expect(mobileDestinationMatches("/team?view=list&tab=members", "/team?tab=members&view=list")).toBe(true);
    expect(mobileDestinationMatches("/team?tab=members&utm_source=bookmark", "/team?tab=members")).toBe(true);
    expect(mobileDestinationMatches("/team?tab=members&tab=departments", "/team?tab=members")).toBe(false);
  });

  it("applies desktop's canonical aliases before resolving mobile routes", () => {
    expect(resolveMobileRoute("/sales-orders", ALL, ALL))
      .toEqual({ t: "menu", to: "/scm/sales-orders", label: "Sales Orders" });
    expect(resolveMobileRoute("/purchase-orders?source=bookmark", ALL, ALL))
      .toEqual({ t: "menu", to: "/scm/purchase-orders", label: "Purchase Orders" });
  });

  it.each(ROUTE_ALIASES.map((alias) => [alias.from, alias.to]))(
    "gives mobile alias %s the same outcome as canonical %s",
    (from, to) => {
      expect(resolveMobileRoute(from, ALL, ALL)).toEqual(resolveMobileRoute(to, ALL, ALL));
    },
  );

  it("treats a trailing slash, a query and a hash as the same page", () => {
    for (const p of ["/scm/purchase-orders/", "/scm/purchase-orders?x=1", "/scm/purchase-orders#top"]) {
      expect(resolveMobileRoute(p, ALL, ALL))
        .toEqual({ t: "menu", to: "/scm/purchase-orders", label: "Purchase Orders" });
    }
  });

  it("decodes an escaped document number", () => {
    expect(resolveMobileRoute("/scm/sales-orders/SO%2F2607%2F001", ALL, ALL))
      .toEqual({ t: "so-detail", docNo: "SO/2607/001" });
  });

  it("fails a malformed escaped document number into 404 instead of throwing", () => {
    expect(resolveMobileRoute("/scm/sales-orders/%E0%A4%A", ALL, ALL))
      .toEqual({ t: "not-found", path: "/scm/sales-orders/%E0%A4%A" });
  });
});
