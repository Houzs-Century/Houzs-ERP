import { describe, expect, it } from "vitest";
import { NAV_TABS, type NavTab } from "./Sidebar";
import { makeNavFilter, type NavFilterCtx } from "./navFilter";
import type { AccessLevel, AuthUser } from "../types";

/**
 * DELIVERY TO INVOICE IS FINANCE SETUP (owner 2026-12-09: setup 放在 finance
 * 的 setup 吧). Finance, who flips its switch, finds it in Finance > Setup and
 * no longer gets a Transportation menu for it. Operation, who keep its Problem
 * reasons, open it from the Problem reasons button on Delivery Problems, so it
 * is not in their menu.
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
  it("Finance, with only the voucher key, finds it under Finance > Setup and gets no Transportation menu", () => {
    expect(seen(person(["scm.payment_voucher.post"]), ["scm.finance", "scm.finance.accounting"])).toEqual({ parents: ["Setup"], transport: [] });
  });

  it("Finance setup access without the voucher key does not show it: only that key flips the switch", () => {
    expect(seen(person([]), ["scm.finance", "scm.finance.setup"]).parents).toEqual([]);
  });

  it("Operation keeps Delivery Problems in Transportation and has no menu entry for it", () => {
    const r = seen(person(["scm.access"]), ["scm.transportation", "scm.transportation.coverage", "scm.transportation.drivers", "scm.sales", "scm.sales.delivery"]);
    expect(r.parents).toEqual([]);
    expect(r.transport).toContain("Delivery Problems");
    expect(r.transport).not.toContain("Delivery to Invoice");
  });

  it("the owner (*) finds it once, under Finance > Setup", () => {
    expect(seen(person(["*"]), []).parents).toEqual(["Setup"]);
  });

  it("someone without the voucher key or transport access does not see it", () => {
    expect(seen(person(["scm.access"]), ["scm.warehouse", "scm.warehouse.inventory"]).parents).toEqual([]);
  });
});
