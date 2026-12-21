import { describe, expect, it } from "vitest";
import { NAV_TABS, type NavTab } from "./Sidebar";
import { makeNavFilter, type NavFilterCtx } from "./navFilter";
import type { AccessLevel, AuthUser } from "../types";

/**
 * HC-0305: a Purchaser on a full-cohort position (Operation Executive) saw the
 * whole Finance menu because `scm.access` stood in for the role's Finance cells.
 * Once the role's Finance cells decide, None hides the page; the requester's
 * Payment Requests entry stays.
 */

const LEVELS: Record<string, AccessLevel> = {
  "scm.sales.orders": "edit",
  "scm.sales.delivery": "view",
  "scm.finance": "full",
  "scm.finance.accounting": "none",
  "scm.finance.outstanding": "none",
  "scm.finance.money_in": "none",
  "scm.finance.money_out": "none",
  "scm.finance.bank": "none",
};

const purchaser = (financeConfigured: boolean): AuthUser =>
  ({
    id: 5, email: "p@example.test", name: "P", role_id: 330, role_name: "Purchaser", status: "active",
    permissions: ["scm.access", "scm.payment_request.create"],
    position_name: "Operation Executive", department_name: "Operation Department",
    scm_l2_configured: false, scm_finance_configured: financeConfigured,
  }) as AuthUser;

const ctxFor = (user: AuthUser): NavFilterCtx => ({
  user,
  can: (p) => user.permissions.includes(p),
  pageAccess: (k): AccessLevel => LEVELS[k] ?? "none",
});

function visibleLinks(user: AuthUser): string[] {
  const filterTab = makeNavFilter(ctxFor(user));
  const out: string[] = [];
  const walk = (t: NavTab) => {
    if (t.to) out.push(t.to);
    (t.children ?? []).forEach(walk);
  };
  NAV_TABS.map(filterTab)
    .filter((t): t is NavTab => t !== null)
    .forEach(walk);
  return out;
}

describe("Finance menu follows the role matrix (HC-0305)", () => {
  it("Finance pages set to None are hidden; Payment Requests stays", () => {
    const links = visibleLinks(purchaser(true));
    expect(links).not.toContain("/scm/receipts");
    expect(links).not.toContain("/scm/outstanding");
    expect(links).not.toContain("/scm/payment-vouchers");
    expect(links).toContain("/scm/payment-requests");
  });

  it("before the role's Finance cells count, scm.access still showed them", () => {
    const links = visibleLinks(purchaser(false));
    expect(links).toContain("/scm/receipts");
    expect(links).toContain("/scm/outstanding");
  });
});
