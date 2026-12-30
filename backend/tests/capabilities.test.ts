// ----------------------------------------------------------------------------
// capabilities — the AGREEMENT suite.
//
// The registry's whole value is the claim that a capability cannot disagree with
// the gate it describes. That claim has to be MECHANISED, not asserted in a
// comment, because the comment is exactly what was already there when the drift
// happened: SalesOrderMaintenance.tsx carried a docblock explaining that
// `scm.config.write` was the right key, while the gate had grown a second term.
//
// So every test below runs the CAPABILITY and the LIVE BACKEND GATE over the
// same caller and pins the two equal — over every position in the live prod
// snapshot, not over a hand-picked three. If someone widens a gate and forgets
// the capability (or the reverse), a position falls out of alignment and CI says
// which one.
// ----------------------------------------------------------------------------

import { isCrewScopedUser, isDefectReviewerPosition } from "../src/services/projectGates";
import { canUseAssistant } from "../src/services/assistant-scope";
import { describe, expect, test } from "vitest";
import {
  CAPABILITY_KEYS,
  resolveCapabilities,
  hasCapability,
  type CapabilityCaller,
  type CapabilityKey,
} from "../src/services/capabilities";
import { POSITION_ACCESS_SNAPSHOT } from "../src/services/positionAccessSnapshot";
import {
  isDirectorUser,
  isFinanceViewer,
  isProductCostViewer,
  isSalesDirectorUser,
  isSalesUser,
} from "../src/services/pmsAccess";
import { moneyWriteDenial, resolvePositionPolicy } from "../src/services/positionPolicy";
import { fairReportAccess } from "../src/scm/lib/fair-report";
import { hasPermission } from "../src/services/permissions";
import type { AuthUser } from "../src/services/auth";

/* ── The caller matrix ──────────────────────────────────────────────────────
   Every live prod position, crossed with the three permission shapes that
   change an answer: no flat grants, the `*` wildcard, and each of the flat keys
   a capability reads. Plus the shapes that are NOT positions at all — the
   positionless legacy user and the unidentifiable caller — because those are
   where fail-open bugs live. */

const FLAT_KEYS_UNDER_TEST = ["scm.config.write", "scm.so.view_all", "it.view"] as const;

interface NamedCaller {
  label: string;
  caller: CapabilityCaller;
}

const CALLERS: NamedCaller[] = [];

for (const p of POSITION_ACCESS_SNAPSHOT) {
  CALLERS.push({
    label: `${p.name} — no flat grants`,
    caller: { position_name: p.name, department_name: p.department_name, permissions: [] },
  });
  CALLERS.push({
    label: `${p.name} — wildcard`,
    caller: { position_name: p.name, department_name: p.department_name, permissions: ["*"] },
  });
  for (const k of FLAT_KEYS_UNDER_TEST) {
    CALLERS.push({
      label: `${p.name} — holds ${k}`,
      caller: { position_name: p.name, department_name: p.department_name, permissions: [k] },
    });
  }
}

// Positionless / unidentifiable shapes — the legacy role-matrix user and the
// caller whose org fields never hydrated.
CALLERS.push({ label: "positionless, no grants", caller: { permissions: [] } });
CALLERS.push({ label: "positionless, wildcard", caller: { permissions: ["*"] } });
CALLERS.push({
  label: "positionless, Sales department",
  caller: { department_name: "Sales Department", permissions: [] },
});
CALLERS.push({ label: "empty caller object", caller: {} });
CALLERS.push({
  label: "Sales Executive, ticked to view other sales",
  caller: { position_name: "Sales Executive", department_name: "Sales Department", permissions: [], can_view_other_sales: true },
});

// The 2990 POS marketing Title (owner 2026-10-08) is not in the prod snapshot,
// so without these no caller would take pos.marketing's true branch — plus the
// near-misses an exact-name rule must refuse.
for (const name of ["Sales Marketing", "  sales   MARKETING ", "Sales Marketing Intern"]) {
  for (const permissions of [[], ["*"], ["scm.so.view_all"]]) {
    CALLERS.push({
      label: `"${name}" — ${permissions.join(",") || "no flat grants"}`,
      caller: { position_name: name, department_name: "Sales Department", permissions },
    });
  }
}

/** The registry reads only these fields; the live gates take an AuthUser. This
 *  is the same adapter capabilities.ts uses internally, restated here so the
 *  test feeds the GATE independently rather than through the code under test. */
function asAuthUser(u: CapabilityCaller): AuthUser {
  return {
    position_name: u.position_name ?? null,
    department_name: u.department_name ?? null,
    permissions_set: u.permissions_set ?? new Set(u.permissions ?? []),
  } as unknown as AuthUser;
}

/* ── The gate side of each pairing ──────────────────────────────────────────
   Each entry re-expresses the LIVE gate independently of capabilities.ts. Where
   the gate takes a Hono context (scm/lib/houzs-perms), it is restated over the
   same inputs the context would have supplied — houzsUser's permissions_set,
   position_name and department_name, which scm/middleware/auth.ts mirrors for
   exactly these checks. */

const GATES: Record<CapabilityKey, (u: CapabilityCaller) => boolean> = {
  // houzs-perms.canWriteScmConfig
  "scm.config.write": (u) =>
    hasPermission(u.permissions_set ?? u.permissions ?? [], "scm.config.write") ||
    resolvePositionPolicy({
      position_name: u.position_name ?? null,
      department_name: u.department_name ?? null,
    }).flags.canWriteConfig,

  "scm.postage.on": () => true,

  // scm/routes/postage-switch.ts
  "scm.postage.switch": (u) => hasPermission(u.permissions_set ?? u.permissions ?? [], "settings.manage"),

  // Houzs-TMS src/auth/access.ts, READ_SETTINGS, and who may change the switch
  "scm.courierSettings.open": (u) =>
    GATES["scm.postage.switch"](u) ||
    (!isSalesUser(asAuthUser(u)) && (GATES["scm.config.write"](u) || (u.position_capabilities ?? []).includes("scm.do.courier_manage"))),

  // houzs-perms.canViewScmFinance
  "scm.finance.view": (u) => isFinanceViewer(asAuthUser(u)),

  // houzs-perms.canViewScmProductCost
  "scm.productCost.view": (u) => isProductCostViewer(asAuthUser(u)),

  // houzs-perms.canViewAllSales
  "scm.sales.viewAll": (u) =>
    hasPermission(u.permissions_set ?? u.permissions ?? [], "scm.so.view_all") ||
    isDirectorUser(asAuthUser(u)),

  // houzs-perms.canViewAllSalesOrders
  "scm.so.viewAll": (u) => GATES["scm.sales.viewAll"](u) || u.can_view_other_sales === true,

  // area-guard's money rule: a null denial reason IS the grant.
  // scm/routes/accounting-order-costs.ts canOpen (Finance key or the Fill order costs role key)
  "scm.orderCosts.open": (u) => {
    const g = u.permissions_set ?? u.permissions ?? [];
    return hasPermission(g, "scm.payment_voucher.post") || hasPermission(g, "scm.order_costs.fill");
  },

  "scm.money.move": (u) =>
    moneyWriteDenial(
      {
        permissions: u.permissions,
        permissions_set: u.permissions_set,
        position_name: u.position_name ?? null,
      },
      "scm.finance.accounting",
      "POST",
    ) === null,

  "fair.so.view": (u) => fairReportAccess("so", asAuthUser(u)).allowed,
  "fair.do.view": (u) => fairReportAccess("do", asAuthUser(u)).allowed,
  "fair.invoice.view": (u) => fairReportAccess("invoice", asAuthUser(u)).allowed,

  // "open the report at all" = allowed on ANY stage. Stated as the explicit OR of
  // the three stages (not the code's FAIR_STAGES.some) so this is an independent
  // re-expression of the rule, not a copy of the implementation.
  "fair.report.view": (u) =>
    fairReportAccess("so", asAuthUser(u)).allowed ||
    fairReportAccess("do", asAuthUser(u)).allowed ||
    fairReportAccess("invoice", asAuthUser(u)).allowed,

  "org.sales.staff": (u) => isSalesUser(asAuthUser(u)),
  "org.director": (u) => isDirectorUser(asAuthUser(u)),
  "org.salesDirector": (u) => isSalesDirectorUser(asAuthUser(u)),
  "org.defect.reviewer": (u) => isDefectReviewerPosition(asAuthUser(u)),
  "org.crew.scoped": (u) => isCrewScopedUser(asAuthUser(u)),
  "org.assistant.use": (u) => canUseAssistant(asAuthUser(u)),

  // it.view, and the wildcard passes since the IT pages opened to Owner.
  "it.pages.view": (u) => hasPermission(u.permissions_set ?? u.permissions ?? [], "it.view"),

  // The composed page-open tier — union of the write gate and the read tier.
  "scm.maintenance.open": (u) =>
    GATES["scm.config.write"](u) || GATES["org.director"](u),

  // pmsAccess.isPosMarketingAccount: Sales, not a director, and EXACTLY the
  // Title "Sales Marketing" once casing and spacing are normalised.
  "pos.marketing": (u) =>
    isSalesUser(asAuthUser(u)) &&
    !isDirectorUser(asAuthUser(u)) &&
    (u.position_name ?? "").toLowerCase().replace(/\s+/g, " ").trim() === "sales marketing",
};

describe("capabilities — every key answers exactly what its backend gate answers", () => {
  test("the registry and the GATES table cover the same key set", () => {
    // If this fails, someone added a capability without pairing it to a gate —
    // which is how a capability becomes a UI hint with nothing behind it.
    expect([...CAPABILITY_KEYS].sort()).toEqual(Object.keys(GATES).sort());
  });

  for (const key of Object.keys(GATES) as CapabilityKey[]) {
    test(`${key} agrees with its gate for every caller in the matrix`, () => {
      const disagreements: string[] = [];
      for (const { label, caller } of CALLERS) {
        const fromCapability = resolveCapabilities(caller)[key];
        const fromGate = GATES[key](caller);
        if (fromCapability !== fromGate) {
          disagreements.push(
            `${label}: capability=${fromCapability} gate=${fromGate}`,
          );
        }
      }
      expect(disagreements).toEqual([]);
    });
  }

  test("hasCapability matches resolveCapabilities for every key and caller", () => {
    for (const { caller } of CALLERS) {
      const set = resolveCapabilities(caller);
      for (const key of CAPABILITY_KEYS) {
        expect(hasCapability(caller, key)).toBe(set[key]);
      }
    }
  });
});

describe("capabilities — fails CLOSED", () => {
  test("a null caller denies EVERY capability", () => {
    const set = resolveCapabilities(null);
    for (const key of CAPABILITY_KEYS) expect(set[key]).toBe(false);
  });

  test("an undefined caller denies EVERY capability", () => {
    const set = resolveCapabilities(undefined);
    for (const key of CAPABILITY_KEYS) expect(set[key]).toBe(false);
  });

  test("hasCapability denies on a null caller", () => {
    for (const key of CAPABILITY_KEYS) expect(hasCapability(null, key)).toBe(false);
  });

  test("the denial set is FULLY POPULATED, never an empty object", () => {
    // An empty map is the fail-open shape: a client reading `caps[key]` off `{}`
    // gets `undefined`, and `undefined` is one careless `?? true` away from a
    // grant. Every key must be present and must be a real boolean.
    const set = resolveCapabilities(null);
    expect(Object.keys(set).sort()).toEqual([...CAPABILITY_KEYS].sort());
    for (const key of CAPABILITY_KEYS) expect(typeof set[key]).toBe("boolean");
  });

  test("every resolved value is a strict boolean, never a truthy proxy", () => {
    for (const { caller } of CALLERS) {
      const set = resolveCapabilities(caller);
      for (const key of CAPABILITY_KEYS) expect(typeof set[key]).toBe("boolean");
    }
  });

  test("the denial set is a fresh object — a consumer cannot mutate a shared deny into a grant", () => {
    const a = resolveCapabilities(null) as Record<CapabilityKey, boolean>;
    a["org.director"] = true;
    expect(resolveCapabilities(null)["org.director"]).toBe(false);
  });
});

describe("scm.maintenance.open — the divergence this PR closes", () => {
  /** Build the caller for a named snapshot position, with no flat grants — the
   *  ordinary case, where the position alone must decide. */
  function positioned(name: string): CapabilityCaller {
    const row = POSITION_ACCESS_SNAPSHOT.find((p) => p.name === name);
    if (!row) throw new Error(`position not in snapshot: ${name}`);
    return { position_name: row.name, department_name: row.department_name, permissions: [] };
  }

  // The four frontend sites gated this page on isDirectorUser ALONE. These are
  // the positions that gap admitted or excluded WRONGLY.
  const CONFIG_POSITIONS = [
    "Procurement/Purchasing",
    "Operation Manager",
    "Operation Executive",
    "Logistic Admin",
  ];

  for (const name of CONFIG_POSITIONS) {
    test(`${name} may OPEN maintenance — the old isDirectorUser gate bounced them`, () => {
      const u = positioned(name);
      // The old frontend predicate.
      expect(isDirectorUser(asAuthUser(u))).toBe(false);
      // What the API actually allows — and now what the capability says.
      expect(GATES["scm.config.write"](u)).toBe(true);
      expect(resolveCapabilities(u)["scm.maintenance.open"]).toBe(true);
      expect(resolveCapabilities(u)["scm.config.write"]).toBe(true);
    });
  }

  /* Owner 2026-09-01 — the Sales Director now MAINTAINS product master data
     (retail price, sofa combos, Model activation / Modular toggles), so the page
     he could already open is no longer read-only for him. Finance Manager below
     is the unchanged read-only case, and is why this test is not simply deleted:
     "opens but cannot write" is still a real state, just not his. */
  test("Sales Director opens the page AND may write config", () => {
    const u = positioned("Sales Director");
    expect(resolveCapabilities(u)["scm.maintenance.open"]).toBe(true);
    expect(resolveCapabilities(u)["scm.config.write"]).toBe(true);
  });

  test("Finance Manager opens the page READ-ONLY", () => {
    const u = positioned("Finance Manager");
    expect(resolveCapabilities(u)["scm.maintenance.open"]).toBe(true);
    expect(resolveCapabilities(u)["scm.config.write"]).toBe(false);
  });

  test("Super Admin both opens and writes", () => {
    const u = positioned("Super Admin");
    expect(resolveCapabilities(u)["scm.maintenance.open"]).toBe(true);
    expect(resolveCapabilities(u)["scm.config.write"]).toBe(true);
  });

  for (const name of ["Sales Manager", "Sales Executive", "Sales Person"]) {
    test(`${name} stays OUT — the owner's 2026-07-15 ruling is not weakened`, () => {
      const u = positioned(name);
      expect(resolveCapabilities(u)["scm.maintenance.open"]).toBe(false);
    });
  }

  for (const name of ["Driver", "Helper", "Storekeeper"]) {
    test(`${name} stays OUT`, () => {
      const u = positioned(name);
      expect(resolveCapabilities(u)["scm.maintenance.open"]).toBe(false);
    });
  }

  test("the new gate is ADDITIVE — nobody who could open the page loses it", () => {
    // Formally: for every caller in the matrix, old ⇒ new.
    for (const { label, caller } of CALLERS) {
      const oldGate = isDirectorUser(asAuthUser(caller));
      if (oldGate) {
        expect(
          resolveCapabilities(caller)["scm.maintenance.open"],
          `${label} could open the page before and must still be able to`,
        ).toBe(true);
      }
    }
  });
});

describe("pos.marketing — the 2990 POS marketing account", () => {
  const sales = (position_name: string, extra: Partial<CapabilityCaller> = {}): CapabilityCaller => ({
    position_name, department_name: "Sales Department", permissions: [], ...extra,
  });
  const policy = (cohort: "sales" | "full", profile: "rep" | "director" | null) => ({
    position_id: 999, cohort, profile, can_move_money: false, can_write_config: false, is_fleet: false, duty: "other" as const,
  });

  test("the Sales Marketing Title is the marketing account", () => {
    expect(resolveCapabilities(sales("Sales Marketing"))["pos.marketing"]).toBe(true);
    expect(resolveCapabilities(sales("Sales Marketing", { position_policy: policy("sales", "rep") }))["pos.marketing"]).toBe(true);
  });

  test("a Title that only contains the words is not — a rename must not grant it", () => {
    for (const name of ["Sales Marketing Intern", "Marketing Sales", "Sales & Marketing", "Marketing"]) {
      expect(resolveCapabilities(sales(name))["pos.marketing"], name).toBe(false);
    }
  });

  test("an ordinary salesperson is not", () => {
    for (const name of ["Sales Executive", "Sales Manager", "Sales Person"]) {
      expect(resolveCapabilities(sales(name))["pos.marketing"], name).toBe(false);
    }
  });

  test("the wildcard never makes anyone the marketing account, so an Owner's orders are never blocked", () => {
    expect(resolveCapabilities(sales("Sales Marketing", { permissions: ["*"] }))["pos.marketing"]).toBe(false);
    expect(resolveCapabilities({ permissions: ["*"] })["pos.marketing"]).toBe(false);
  });

  test("the Title's row wins: a director profile or a non-sales cohort is not the marketing account", () => {
    expect(resolveCapabilities(sales("Sales Marketing", { position_policy: policy("sales", "director") }))["pos.marketing"]).toBe(false);
    expect(resolveCapabilities(sales("Sales Marketing", { position_policy: policy("full", null) }))["pos.marketing"]).toBe(false);
  });
});
