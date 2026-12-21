import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { resolveMemberPageAccess } from "../src/services/memberPageAccess";
import { policyRowFromDb } from "../src/services/positionPolicyRows";
import { scmAreaGuard, scmAreaReadable } from "../src/scm/middleware/area-guard";
import { AUTHZ_ENVELOPE_VERSION, type AuthUser } from "../src/services/auth";

/**
 * HC-0305: a full-cohort position (Operation Executive, Logistic Admin...) kept
 * the role's Finance cells inert, so a Purchaser whose role sets Finance to None
 * still opened every Finance page. Finance now follows the role's matrix; every
 * other SCM area keeps the umbrella, so a `view` cell there does not take away
 * a write the person does today.
 */

const FINANCE_SUBPAGES = [
  "accounting", "outstanding", "money_in", "money_out", "bank", "books", "reports", "forecast", "setup",
].map((k) => `scm.finance.${k}`);

const PURCHASER_ROWS: Array<{ page_key: string; level: string }> = [
  { page_key: "scm", level: "full" },
  { page_key: "scm.sales", level: "full" },
  { page_key: "scm.sales.orders", level: "edit" },
  { page_key: "scm.sales.delivery", level: "view" },
  { page_key: "scm.sales.invoices", level: "view" },
  { page_key: "scm.procurement", level: "full" },
  { page_key: "scm.procurement.po", level: "full" },
  { page_key: "scm.finance", level: "full" },
  ...FINANCE_SUBPAGES.map((k) => ({ page_key: k, level: k === "scm.finance.money_out" ? "view" : "none" })),
];

const fullPosition = policyRowFromDb({
  position_id: 12, cohort: "full", profile: null, can_move_money: 0, can_write_config: 1, is_fleet: 0, duty: "other",
});
const godPosition = policyRowFromDb({
  position_id: 1, cohort: "god", profile: null, can_move_money: 1, can_write_config: 1, is_fleet: 0, duty: "other",
});

function member(opts: {
  perms: string[];
  positionPolicy: ReturnType<typeof policyRowFromDb>;
  positionName: string;
  roleRows: Array<{ page_key: string; level: string }>;
}): AuthUser {
  const permissionsSet = new Set(opts.perms);
  const r = resolveMemberPageAccess({
    permissionsSet,
    positionId: 12,
    positionName: opts.positionName,
    departmentName: "Operation Department",
    positionPolicy: opts.positionPolicy,
    roleRows: opts.roleRows,
  });
  return {
    id: 5, email: "zztest@houzs.test", name: "ZZTEST", role_id: 330, role_name: "Purchaser",
    position_id: 12, position_name: opts.positionName, status: "active",
    permissions: opts.perms, permissions_set: permissionsSet,
    manager_id: null, scope_to_pic: false, department_id: null, department_name: "Operation Department",
    brand_scope: null, page_access: r.pageAccess, position_policy: opts.positionPolicy,
    scm_l2_configured: r.scmL2Configured, scm_finance_configured: r.scmFinanceConfigured,
  } as AuthUser;
}

const purchaser = (): AuthUser =>
  member({ perms: ["scm.access", "scm.payment_request.create"], positionPolicy: fullPosition, positionName: "Operation Executive", roleRows: PURCHASER_ROWS });

async function status(user: AuthUser, area: string, method: "GET" | "POST"): Promise<number> {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user as never);
    await next();
  });
  app.use("*", scmAreaGuard(area));
  app.all("/x", (c) => c.json({ ok: true }));
  return (await app.request("/x", { method })).status;
}

describe("HC-0305: Finance follows the role matrix for a full-cohort position", () => {
  it("a Purchaser on Operation Executive is Finance-configured, not SCM-configured", () => {
    const u = purchaser();
    expect(u.scm_finance_configured).toBe(true);
    expect(u.scm_l2_configured).toBe(false);
  });

  it("Finance pages set to None are refused, read and write", async () => {
    const u = purchaser();
    expect(await status(u, "scm.finance.accounting", "GET")).toBe(403);
    expect(await status(u, "scm.finance.outstanding", "GET")).toBe(403);
    expect(await status(u, "scm.finance.money_in", "POST")).toBe(403);
    expect(scmAreaReadable(u, "scm.finance.accounting")).toBe(false);
  });

  it("a Finance page set to View can still be read", async () => {
    expect(await status(purchaser(), "scm.finance.money_out", "GET")).toBe(200);
  });

  it("every other SCM area keeps today's behaviour: a View cell still lets the DO be written", async () => {
    const u = purchaser();
    expect(await status(u, "scm.sales.delivery", "POST")).toBe(200);
    expect(await status(u, "scm.sales.invoices", "POST")).toBe(200);
    expect(await status(u, "scm.transportation.drivers", "GET")).toBe(200);
    expect(scmAreaReadable(u, "scm.transportation.drivers")).toBe(true);
  });

  it("a role whose Finance is open keeps it", async () => {
    const rows = PURCHASER_ROWS.map((r) => (r.page_key.startsWith("scm.finance") ? { ...r, level: "view" } : r));
    const u = member({ perms: ["scm.access"], positionPolicy: fullPosition, positionName: "IT Developer Executive", roleRows: rows });
    expect(await status(u, "scm.finance.accounting", "GET")).toBe(200);
  });

  it("a role with no matrix rows is not locked out", async () => {
    const u = member({ perms: ["scm.access"], positionPolicy: fullPosition, positionName: "Operation Executive", roleRows: [] });
    expect(u.scm_finance_configured).toBe(false);
    expect(await status(u, "scm.finance.accounting", "GET")).toBe(200);
  });

  it("the wildcard and a god-cohort position are untouched", async () => {
    const owner = member({ perms: ["*"], positionPolicy: fullPosition, positionName: "Operation Executive", roleRows: PURCHASER_ROWS });
    expect(owner.scm_finance_configured).toBe(false);
    expect(await status(owner, "scm.finance.accounting", "GET")).toBe(200);

    const god = member({ perms: ["scm.access"], positionPolicy: godPosition, positionName: "Managing Director", roleRows: PURCHASER_ROWS });
    expect(god.scm_finance_configured).toBe(false);
    expect(await status(god, "scm.finance.accounting", "GET")).toBe(200);
  });
});

describe("HC-0305: signed-in staff pick the rule up", () => {
  it("the cached authz envelope version moved past 10, so pre-deploy caches are rebuilt", () => {
    expect(AUTHZ_ENVELOPE_VERSION).toBeGreaterThanOrEqual(11);
  });
});
