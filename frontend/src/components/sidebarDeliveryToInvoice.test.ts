import { describe, expect, it } from "vitest";
import { NAV_TABS, type NavTab } from "./Sidebar";
import { makeNavFilter, type NavFilterCtx } from "./navFilter";
import type { AccessLevel, AuthUser } from "../types";

/**
 * DELIVERY TO INVOICE UNDER TRANSPORTATION (owner 2026-12-09: 别放在 problem
 * reason，放在 under transportation). Finance, who flips its switch, and
 * Operation, who keep its Problem reasons, both find it there, right after
 * Driver Problems.
 */

const person = (permissions: string[]): AuthUser =>
  ({
    id: 9, email: "p@example.test", name: "P", role_id: 1, role_name: "user", status: "active",
    permissions, position_name: "Executive", department_name: "Operation", scm_l2_configured: true,
  }) as AuthUser;

const ctxFor = (user: AuthUser, pages: string[]): NavFilterCtx => ({
  user,
  can: (p) => user.permissions.includes("*") || user.permissions.includes(p),
  pageAccess: (k): AccessLevel => (user.permissions.includes("*") || pages.includes(k) ? "full" : "none"),
});

function seen(user: AuthUser, pages: string[]): { parents: string[]; transport: string[] } {
  const filterTab = makeNavFilter(ctxFor(user, pages));
  const parents: string[] = [];
  let transport: string[] = [];
  const walk = (t: NavTab) => {
    if (t.groupId === "scm-transportation") transport = (t.children ?? []).map((c) => c.label);
    for (const c of t.children ?? []) {
      if (c.to === "/scm/delivery-to-invoice") parents.push(t.label);
      walk(c);
    }
  };
  NAV_TABS.map(filterTab).filter((t): t is NavTab => t !== null).forEach(walk);
  return { parents, transport };
}

describe("Delivery to Invoice in the sidebar", () => {
  it("Finance, with only the voucher key, finds it under Transportation and nothing else there", () => {
    expect(seen(person(["scm.payment_voucher.post"]), ["scm.finance", "scm.finance.accounting"])).toEqual({ parents: ["Transportation"], transport: ["Delivery to Invoice"] });
  });

  it("Operation finds it under Transportation, right after Driver Problems", () => {
    const r = seen(person(["scm.access"]), ["scm.transportation", "scm.transportation.coverage", "scm.transportation.drivers", "scm.sales", "scm.sales.delivery"]);
    expect(r.parents).toEqual(["Transportation"]);
    expect(r.transport.indexOf("Delivery to Invoice")).toBe(r.transport.indexOf("Driver Problems") + 1);
  });

  it("the owner (*) finds it once, under Transportation", () => {
    expect(seen(person(["*"]), []).parents).toEqual(["Transportation"]);
  });

  it("someone with neither the voucher key nor transport access does not see it", () => {
    expect(seen(person(["scm.access"]), ["scm.warehouse", "scm.warehouse.inventory"]).parents).toEqual([]);
  });
});
