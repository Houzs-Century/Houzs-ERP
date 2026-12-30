import { describe, it, expect } from "vitest";
import { NAV_TABS, type NavTab } from "./Sidebar";
import { makeNavFilter, makeNavVisible, type NavFilterCtx } from "./navFilter";
import type { AuthUser } from "../types";

/**
 * Desktop/phone nav agreement — owner's standing rule: "電腦電話的權限應該一樣的"
 * (the laptop and the phone must grant the same thing).
 *
 * The two surfaces consume NAV_TABS through DIFFERENT walks: the desktop filters
 * the TREE (a hidden group is dropped whole, children unmapped), the phone gates
 * each destination against the matching LEAF. So a leaf can disagree with itself
 * across surfaces without either walk looking wrong on its own — that is exactly
 * how the Amendments rule below sat dead on desktop for a day while shipping on
 * the phone. These tests pin the agreement itself, not either walk.
 */

const rep = (over: Partial<AuthUser> = {}): AuthUser =>
  ({
    id: 1,
    email: "rep@example.test",
    name: "Rep",
    role_id: 1,
    role_name: "user",
    status: "active",
    permissions: [],
    position_name: "Sales Executive",
    department_name: "Sales Department",
    ...over,
  }) as AuthUser;

const ctxFor = (
  user: AuthUser,
  access: Record<string, string> = {},
): NavFilterCtx => ({
  user,
  can: (p) => (user.permissions ?? []).includes(p),
  pageAccess: (page) => (access[page] ?? "none") as never,
});

function desktopPaths(ctx: NavFilterCtx): string[] {
  const filterTab = makeNavFilter(ctx);
  const out: string[] = [];
  const walk = (t: NavTab) => {
    if (t.to) out.push(t.to.split("?")[0]);
    (t.children ?? []).forEach(walk);
  };
  NAV_TABS.map(filterTab)
    .filter((t): t is NavTab => t !== null)
    .forEach(walk);
  return out;
}

function phoneAllows(ctx: NavFilterCtx, to: string): boolean {
  const navVisible = makeNavVisible(ctx);
  const flat: NavTab[] = [];
  const walk = (t: NavTab) => {
    flat.push(t);
    (t.children ?? []).forEach(walk);
  };
  NAV_TABS.forEach(walk);
  const path = to.split("?")[0];
  const matches = flat.filter((t) => t.to?.split("?")[0] === path);
  return matches.length === 0 ? false : matches.some(navVisible);
}

describe("nav — Amendments for a sales rep (owner rule 2026-07-16)", () => {
  const access = { "scm.sales.orders": "edit" };

  it("shows Amendments on BOTH desktop and phone", () => {
    const ctx = ctxFor(rep(), access);
    expect(desktopPaths(ctx)).toContain("/scm/amendments");
    expect(phoneAllows(ctx, "/scm/amendments")).toBe(true);
  });

  it("shows it exactly once on desktop — no duplicate row", () => {
    const ctx = ctxFor(rep(), access);
    const hits = desktopPaths(ctx).filter((p) => p === "/scm/amendments");
    expect(hits).toHaveLength(1);
  });

  it("shows Amendments even with no SCM page access at all", () => {
    const ctx = ctxFor(rep(), {});
    expect(desktopPaths(ctx)).toContain("/scm/amendments");
    expect(phoneAllows(ctx, "/scm/amendments")).toBe(true);
  });
});

describe("nav — Courier Packing", () => {
  const packer = (capability: string, postageOn = true) =>
    ctxFor(rep({ position_name: "Logistic Admin", department_name: "Operation", position_capabilities: [capability], capabilities: { "scm.postage.on": postageOn } }), {
      "scm.sales": "partial",
      "scm.sales.delivery": "edit",
      "scm.transportation.planning": "edit",
    });

  it.each(["scm.do.courier_manage", "scm.do.load"])("shows on desktop AND phone with %s and no warehouse page", (capability) => {
    const ctx = packer(capability);
    expect(desktopPaths(ctx)).toContain("/scm/awb-scan");
    expect(phoneAllows(ctx, "/scm/awb-scan")).toBe(true);
    expect(desktopPaths(ctx)).not.toContain("/scm/inventory");
  });

  it("is hidden with Courier Shipment while postage by SPX is turned off", () => {
    for (const path of ["/scm/awb-scan", "/scm/courier-shipment"]) {
      expect([desktopPaths(packer("scm.do.courier_manage")).includes(path), phoneAllows(packer("scm.do.courier_manage"), path)]).toEqual([true, true]);
      expect([desktopPaths(packer("scm.do.courier_manage", false)).includes(path), phoneAllows(packer("scm.do.courier_manage", false), path)]).toEqual([false, false]);
    }
  });

  it("is hidden without either tick", () => {
    const ctx = packer("scm.do.dispatch");
    expect(desktopPaths(ctx)).not.toContain("/scm/awb-scan");
    expect(phoneAllows(ctx, "/scm/awb-scan")).toBe(false);
  });
});

describe("nav — the rep SCM trim stays trimmed", () => {
  const leaked = [
    "/scm/consignment-orders",
    "/scm/consignment-notes",
    "/scm/consignment-returns",
    "/scm/purchase-consignment-orders",
    "/scm/purchase-consignment-receives",
    "/scm/purchase-consignment-returns",
    "/scm/accounting",
    "/scm/payment-vouchers",
    "/scm/outstanding",
    "/scm/unbilled-deliveries",
    "/scm/currencies",
    "/scm/products",
    "/scm/suppliers",
    "/scm/mrp",
    "/scm/purchase-orders",
    "/scm/grns",
    "/scm/inventory",
    "/scm/stock-takes",
    "/scm/delivery-returns",
  ];

  it.each(leaked)("hides %s from a sales rep on desktop AND phone", (path) => {
    const ctx = ctxFor(rep(), { "scm.sales.orders": "edit" });
    expect(desktopPaths(ctx)).not.toContain(path);
    expect(phoneAllows(ctx, path)).toBe(false);
  });
});

describe("nav — Adjustments gates on scm.warehouse.adjustments after the split (2026-07-18)", () => {
  /* Stock ADJUSTMENT was split off Inventory (owner 2026-07-18): POST
     /inventory/adjustments is now gated server-side on scm.warehouse.adjustments
     by its own area-guard sub-mount (scm/index.ts) — adjusting stock changes
     valuation, so it is separable from viewing inventory. The nav + route now gate
     on that same key. These pin the split from the FE side: the Adjustments entry
     shows for a holder of scm.warehouse.adjustments and is HIDDEN from a holder of
     only scm.warehouse.inventory (who keeps Inventory) — the Storekeeper case. All
     fixtures use an Operation-dept member (not a sales rep) so hideForSalesRep does
     not confound the result, and each sets an L1 area key so the "Supply Chain"
     umbrella (anyAccess = L1 keys only) resolves visible — otherwise the whole
     subtree is dropped before the leaf is reached. */
  const opsMember = (): AuthUser =>
    rep({ position_name: "Storekeeper", department_name: "Operation Department" });

  it("shows Adjustments to a holder of scm.warehouse.adjustments on desktop AND phone", () => {
    const ctx = ctxFor(opsMember(), {
      "scm.warehouse": "view",
      "scm.warehouse.adjustments": "edit",
    });
    expect(desktopPaths(ctx)).toContain("/scm/stock-adjustments");
    expect(phoneAllows(ctx, "/scm/stock-adjustments")).toBe(true);
  });

  it("HIDES Adjustments from the Storekeeper whitelist (warehouse+inventory view, no adjustments), who still sees Inventory", () => {
    const ctx = ctxFor(opsMember(), {
      "scm.warehouse": "view",
      "scm.warehouse.inventory": "view",
      "scm.warehouse.adjustments": "none",
      "scm.warehouse.transfers": "none",
      "scm.warehouse.stock_take": "none",
    });
    const paths = desktopPaths(ctx);
    expect(paths).not.toContain("/scm/stock-adjustments");
    expect(paths).toContain("/scm/inventory");
    expect(phoneAllows(ctx, "/scm/stock-adjustments")).toBe(false);
  });

  it("a full-cohort member (adjustments=full) sees both Inventory and Adjustments", () => {
    const ctx = ctxFor(opsMember(), {
      "scm.warehouse": "full",
      "scm.warehouse.inventory": "full",
      "scm.warehouse.adjustments": "full",
    });
    const paths = desktopPaths(ctx);
    expect(paths).toContain("/scm/stock-adjustments");
    expect(paths).toContain("/scm/inventory");
  });
});

describe("nav — office and director are untouched by the rep leaf", () => {
  const officeAccess = { "scm.sales": "edit", "scm.sales.orders": "edit" };

  it("keeps Amendments for a Sales Director (subgroup path)", () => {
    const dir = rep({
      position_name: "Sales Director",
      project_finance_viewer: true,
    });
    const ctx = ctxFor(dir, officeAccess);
    const hits = desktopPaths(ctx).filter((p) => p === "/scm/amendments");
    expect(hits).toHaveLength(1);
    expect(phoneAllows(ctx, "/scm/amendments")).toBe(true);
  });

  it("keeps Amendments for non-sales office staff", () => {
    const office = rep({
      position_name: "Admin Executive",
      department_name: "Office",
    });
    const ctx = ctxFor(office, officeAccess);
    const hits = desktopPaths(ctx).filter((p) => p === "/scm/amendments");
    expect(hits).toHaveLength(1);
  });

  it("does not give the rep-only leaf to office staff", () => {
    const office = rep({
      position_name: "Admin Executive",
      department_name: "Office",
    });
    const ctx = ctxFor(office, {});
    expect(desktopPaths(ctx)).not.toContain("/scm/amendments");
  });
});

/**
 * Finance + HR lifted OUT of Supply Chain (owner 2026-07-18: "finance and HR is
 * not under supply chain").
 *
 * A lift like this is exactly where nav refactors leak access: as an SCM child a
 * group was gated on parent AND self (filterTab drops a hidden group's subtree
 * unmapped), so moving it to the root SILENTLY REMOVES the parent's half of the
 * condition. These tests pin that nothing widened.
 */
describe("nav — Finance / HR are top-level, not under Supply Chain", () => {
  const admin = () => rep({ permissions: ["*"], position_name: "IT Admin", department_name: "IT Department" });

  const topLevelLabels = (ctx: NavFilterCtx): string[] => {
    const filterTab = makeNavFilter(ctx);
    return NAV_TABS.map(filterTab)
      .filter((t): t is NavTab => t !== null)
      .map((t) => t.label);
  };

  it("both are ROOT entries for a user who can see everything", () => {
    const labels = topLevelLabels(ctxFor(admin()));
    expect(labels).toContain("Finance");
    expect(labels).toContain("HR");
  });

  it("neither is a child of Supply Chain any more", () => {
    const scm = NAV_TABS.find((t) => t.groupId === "scm");
    const childLabels = (scm?.children ?? []).map((c) => c.label);
    expect(childLabels).not.toContain("Finance");
    expect(childLabels).not.toContain("HR");
  });

  it("every Finance and HR URL still resolves — a reorganisation, not a route change", () => {
    const paths = desktopPaths(ctxFor(admin()));
    for (const p of [
      "/scm/accounting", "/scm/payment-vouchers", "/scm/outstanding",
      "/scm/unbilled-deliveries", "/scm/currencies",
      "/scm/hr/commission", "/scm/hr/settings",
    ]) expect(paths).toContain(p);
  });

  it("Finance stays absent for a user with no SCM access at all", () => {
    const ctx = ctxFor(rep({ position_name: "Storekeeper", department_name: "Operation Department" }));
    expect(topLevelLabels(ctx)).not.toContain("Finance");
    expect(desktopPaths(ctx)).not.toContain("/scm/accounting");
  });

  it("a Finance-only grant shows Finance and still no other SCM area", () => {
    const ctx = ctxFor(
      rep({ position_name: "Account Executive", department_name: "Management" }),
      {
        scm: "view",
        "scm.finance": "view",
        "scm.finance.accounting": "view",
        "scm.finance.money_in": "view",
        "scm.finance.money_out": "view",
        "scm.finance.bank": "view",
        "scm.finance.books": "view",
        "scm.finance.reports": "view",
        "scm.finance.forecast": "view",
        "scm.finance.setup": "view",
      },
    );
    const paths = desktopPaths(ctx);
    expect(paths).toContain("/scm/accounting");
    expect(paths).not.toContain("/scm/purchase-orders");
    expect(paths).not.toContain("/scm/inventory");
  });

  it("HR stays absent without an HR permission, even with full SCM access", () => {
    const ctx = ctxFor(
      rep({ position_name: "Purchaser", department_name: "Operation Department" }),
      { scm: "full", "scm.procurement": "full", "scm.procurement.po": "full" },
    );
    expect(topLevelLabels(ctx)).not.toContain("HR");
    expect(desktopPaths(ctx)).not.toContain("/scm/hr/commission");
  });

  it("scm.hr.read alone shows Commission but NOT the HR Settings editor", () => {
    const ctx = ctxFor(
      rep({ permissions: ["scm.hr.read"], position_name: "HR Executive", department_name: "Management" }),
    );
    const paths = desktopPaths(ctx);
    expect(paths).toContain("/scm/hr/commission");
    expect(paths).not.toContain("/scm/hr/settings");
  });

  it("a non-director sales rep sees neither group (hideForSalesRep survives the lift)", () => {
    const ctx = ctxFor(rep({ permissions: ["scm.hr.read"] }), { "scm.sales.orders": "edit" });
    const labels = topLevelLabels(ctx);
    expect(labels).not.toContain("Finance");
    expect(labels).not.toContain("HR");
  });

  it("a sales manager who approves gets Employees & Attendance and nothing else of HR", () => {
    for (const perm of ["hr.leave.approve", "hr.punch.approve", "hr.ot.confirm"]) {
      const paths = desktopPaths(ctxFor(rep({ permissions: [perm] }), { "scm.sales.orders": "edit" }));
      expect(paths).toContain("/hr/employees");
      expect(paths).not.toContain("/scm/hr/commission");
      expect(paths).not.toContain("/scm/hr/settings");
    }
  });

  it("desktop and phone agree on both groups' leaves", () => {
    const ctx = ctxFor(admin());
    for (const p of ["/scm/accounting", "/scm/hr/commission", "/scm/hr/settings"]) {
      expect(desktopPaths(ctx)).toContain(p);
      expect(phoneAllows(ctx, p)).toBe(true);
    }
  });
});

describe("nav — Assistant gates on the org.assistant.use capability", () => {
  const withCap = (v: boolean) =>
    rep({ position_name: "Operation Manager", department_name: "Operation Department", capabilities: { "org.assistant.use": v } });

  it("shows Assistant on desktop AND phone when the capability is true", () => {
    const ctx = ctxFor(withCap(true));
    expect(desktopPaths(ctx)).toContain("/assistant");
    expect(phoneAllows(ctx, "/assistant")).toBe(true);
  });

  it("hides Assistant on both surfaces when the capability is false", () => {
    const ctx = ctxFor(withCap(false));
    expect(desktopPaths(ctx)).not.toContain("/assistant");
    expect(phoneAllows(ctx, "/assistant")).toBe(false);
  });

  it("hides Assistant when no capability set was resolved (fails closed)", () => {
    const ctx = ctxFor(rep({ position_name: "Operation Manager", department_name: "Operation Department" }));
    expect(desktopPaths(ctx)).not.toContain("/assistant");
    expect(phoneAllows(ctx, "/assistant")).toBe(false);
  });
});

describe("nav — every sub-group hub groupId still resolves", () => {
  const findGroup = (tabs: readonly NavTab[], id: string): NavTab | undefined => {
    for (const t of tabs) {
      if (t.groupId === id) return t;
      const hit = t.children && findGroup(t.children, id);
      if (hit) return hit;
    }
    return undefined;
  };

  it.each([
    "scm-sales", "scm-consignment", "scm-procurement",
    "scm-transportation", "scm-warehouse", "scm-finance",
  ])("%s exists and has children to render", (id) => {
    const g = findGroup(NAV_TABS, id);
    expect(g, `groupId "${id}" is mounted by App.tsx but absent from NAV_TABS`).toBeDefined();
    expect(g!.children?.length ?? 0).toBeGreaterThan(0);
  });
});

/* 申请付款 (owner 2026-10-01: 除了 sales team) — the sales team holds no request
   key. Since 2026-10-14 (option A: the refund a salesperson asks for from a Sales
   Order is a payment request of their own) a sales rep sees the entry anyway, to
   read their own requests: the route and the server admit them for that, the
   page offers them no New request, and the server raises nothing for them. */
describe("Payment Requests — the key, or a salesperson reading their own refunds", () => {
  it("a sales rep without the key sees Payment Requests on both surfaces (their own refund requests)", () => {
    const ctx = ctxFor(rep());
    expect(desktopPaths(ctx)).toContain("/scm/payment-requests");
    expect(phoneAllows(ctx, "/scm/payment-requests")).toBe(true);
  });
  it("a holder of the key sees it on both", () => {
    const ctx = ctxFor(rep({ permissions: ["scm.payment_request.create"] }));
    expect(desktopPaths(ctx)).toContain("/scm/payment-requests");
    expect(phoneAllows(ctx, "/scm/payment-requests")).toBe(true);
  });
});

describe("nav — Product Request for every Sales position (owner 2026-10-13: the Sales Director saw no entry)", () => {
  const director = () => rep({ position_name: "Sales Director" });
  const purchaser = () =>
    rep({ position_name: "Procurement/Purchasing", department_name: "Operation Department", permissions: ["scm.access", "scm.product_request.approve"] });
  const storekeeper = () => rep({ position_name: "Storekeeper", department_name: "Operation Department", permissions: [], scm_l2_configured: true });

  it.each([
    ["a sales rep", rep(), { "scm.sales.orders": "edit" }],
    ["the Sales Director", director(), { "scm.sales": "full" }],
    ["the Purchaser", purchaser(), { "scm.consignment.po_orders": "full", "scm.procurement": "full" }],
  ])("shows it to %s exactly once on desktop, and on the phone", (_who, user, access) => {
    const ctx = ctxFor(user, access as Record<string, string>);
    expect(desktopPaths(ctx).filter((p) => p === "/scm/product-requests")).toHaveLength(1);
    expect(phoneAllows(ctx, "/scm/product-requests")).toBe(true);
  });

  it("shows it to Sales even with no SCM page access at all (the route is allowSales)", () => {
    const ctx = ctxFor(director(), {});
    expect(desktopPaths(ctx)).toContain("/scm/product-requests");
    expect(phoneAllows(ctx, "/scm/product-requests")).toBe(true);
  });

  it("hides it from a storekeeper who holds neither key nor area", () => {
    const ctx = ctxFor(storekeeper(), { "scm.warehouse": "full" });
    expect(desktopPaths(ctx)).not.toContain("/scm/product-requests");
    expect(phoneAllows(ctx, "/scm/product-requests")).toBe(false);
  });
});

describe("nav — Order costs: Procurement for purchasing, beside Sales Orders for sales (owner 2026-12-18)", () => {
  const caps = (v: boolean, sales = false) =>
    ({ capabilities: { "scm.orderCosts.open": v, "org.sales.staff": sales } }) as Partial<AuthUser>;
  const hits = (ctx: NavFilterCtx) => desktopPaths(ctx).filter((p) => p === "/scm/order-costs");
  const purchaser = (v: boolean) =>
    rep({ position_name: "Operation Executive", department_name: "Operation Department", permissions: ["scm.access"], ...caps(v) });

  it("a purchaser with the key sees it once, under Procurement", () => {
    const ctx = ctxFor(purchaser(true), { "scm.procurement.po": "full" });
    expect(hits(ctx)).toHaveLength(1);
    const procurement = NAV_TABS.map(makeNavFilter(ctx)).flatMap((t) => t?.children ?? [])
      .find((t) => t.groupId === "scm-procurement");
    expect(procurement?.children?.some((t) => t.to === "/scm/order-costs")).toBe(true);
  });

  it("a salesperson with the key sees it once, beside Sales Orders", () => {
    const ctx = ctxFor(rep(caps(true, true)), { "scm.sales.orders": "view" });
    expect(hits(ctx)).toHaveLength(1);
    expect(NAV_TABS.map(makeNavFilter(ctx)).some((t) => t?.to === "/scm/order-costs")).toBe(true);
  });

  it("nobody without the key sees it", () => {
    expect(hits(ctxFor(rep(caps(false, true)), { "scm.sales.orders": "view" }))).toHaveLength(0);
    expect(hits(ctxFor(purchaser(false), { "scm.procurement.po": "full" }))).toHaveLength(0);
  });
});
