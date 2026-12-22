import { describe, expect, it } from "vitest";
import { emptyHubText, subgroupHubEntries } from "./ScmSubgroupHub";
import type { NavFilterCtx } from "../components/navFilter";
import type { AccessLevel, AuthUser } from "../types";

/**
 * HC-0305: /scm/finance listed every Finance card to anyone holding scm.access,
 * so a Purchaser saw To do, Receipts, Payment vouchers... and each opened to
 * Access denied. The hub now uses the sidebar's rule.
 */

const purchaserLevels: Record<string, AccessLevel> = {
  "scm.finance": "full",
  "scm.finance.money_out": "view",
};

function ctx(user: Partial<AuthUser>, levels: (k: string) => AccessLevel): NavFilterCtx {
  const u = {
    id: 5, email: "p@example.test", name: "P", role_id: 330, role_name: "Purchaser", status: "active",
    position_name: "Operation Executive", department_name: "Operation Department",
    ...user,
  } as AuthUser;
  return { user: u, can: (p) => u.permissions.includes(p), pageAccess: levels };
}

const purchaser = ctx(
  { permissions: ["scm.access", "scm.payment_request.create"], scm_l2_configured: false, scm_finance_configured: true },
  (k) => purchaserLevels[k] ?? "none",
);
const finance = ctx(
  { permissions: ["scm.access", "scm.payment_voucher.create", "scm.payment_voucher.post"], scm_l2_configured: false, scm_finance_configured: true },
  () => "full",
);

const links = (c: NavFilterCtx) => subgroupHubEntries("scm-finance", c).kids.map((k) => k.to);

describe("Finance hub follows the sidebar (HC-0305)", () => {
  it("a Purchaser with Accounting None gets no Accounting card", () => {
    const got = links(purchaser);
    expect(got).not.toContain("/scm/finance");
    expect(got).not.toContain("/scm/daily-bank?view=board");
    expect(got).not.toContain("/scm/receipts");
    expect(got).not.toContain("/scm/outstanding");
  });

  it("a Finance user keeps the cards", () => {
    const got = links(finance);
    expect(got).toContain("/scm/finance");
    expect(got).toContain("/scm/receipts");
    expect(got).toContain("/scm/payment-vouchers");
    expect(got.length).toBeGreaterThan(10);
  });

  it("with every card hidden the hub says so", () => {
    const nobody = ctx({ permissions: [], scm_l2_configured: false, scm_finance_configured: true }, () => "none");
    expect(links(nobody)).toEqual([]);
    expect(emptyHubText("scm-finance", "Finance")).toBe("No Finance pages");
  });
});
