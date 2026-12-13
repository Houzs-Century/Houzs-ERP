import { describe, it, expect } from "vitest";
import {
  isDirectorUser,
  isSalesDirectorUser,
  canOperateDeliveryOrders,
  canOperateSalesInvoices,
  canSeeSoloOrganizer,
  canCreateEvent,
  canChangeProjectCreators,
} from "./salesAccess";
import type { AuthUser } from "../types";


const u = (over: Partial<AuthUser> = {}): AuthUser =>
  ({
    id: 1,
    email: "t@example.test",
    name: "T",
    role_id: 1,
    role_name: "user",
    status: "active",
    permissions: [],
    position_name: null,
    department_name: null,
    ...over,
  }) as AuthUser;

const LOCKSTEP_SALES_DIRECTOR: ReadonlyArray<[string, boolean]> = [
  ["Sales Director", true],
  ["  sales director ", true],
  ["Assistant to Sales Director", false],
  ["Sales Executive", false],
  ["Sales Manager", false],
];

describe("salesAccess — director/sales-director classification", () => {
  it("isDirectorUser reads the org.director capability and fails CLOSED", () => {
    expect(isDirectorUser(u({ capabilities: { "org.director": true } }))).toBe(true);
    expect(isDirectorUser(u({ capabilities: { "org.director": false } }))).toBe(false);
    expect(isDirectorUser(u({ position_name: "Super Admin" }))).toBe(false);
    expect(isDirectorUser(u({ permissions: ["*"], project_finance_viewer: true }))).toBe(false);
    expect(isDirectorUser(null)).toBe(false);
  });

  it("isSalesDirectorUser matches ONLY the exact 'Sales Director'", () => {
    for (const [name, expected] of LOCKSTEP_SALES_DIRECTOR) {
      expect(isSalesDirectorUser(u({ position_name: name }))).toBe(expected);
    }
  });
});


const gate = (
  user: AuthUser,
  access: Record<string, string> = {},
  wildcard = false,
) => ({
  user,
  can: (p: string) => (wildcard ? true : p === "__never__"),
  pageAccess: ((page: string) =>
    (wildcard ? "full" : (access[page] ?? "none"))) as (p: string) => never,
});

describe("canOperateDeliveryOrders / canOperateSalesInvoices", () => {
  it("the Sales cohort may NOT operate a DO or an SI — owner: they only look", () => {
    for (const who of [
      u({ position_name: "Sales Executive", department_name: "Sales Department" }),
      u({ position_name: "Sales Manager", department_name: "Sales Department" }),
      // "sales director 算sales" + "DO SI 只能看 salesdirector".
      u({ position_name: "Sales Director", department_name: "Sales Department" }),
      u({ position_name: null, department_name: "Sales Department" }),
    ]) {
      const g = gate(who, {
        "scm.sales.delivery": "view",
        "scm.sales.invoices": "view",
      });
      expect(canOperateDeliveryOrders(g.user, g.can, g.pageAccess)).toBe(false);
      expect(canOperateSalesInvoices(g.user, g.can, g.pageAccess)).toBe(false);
    }
  });

  it("a Sales user is denied even if the matrix says edit — the JD is the rule", () => {
    const g = gate(
      u({ position_name: "Sales Executive", department_name: "Sales Department" }),
      { "scm.sales.delivery": "full", "scm.sales.invoices": "full" },
    );
    expect(canOperateDeliveryOrders(g.user, g.can, g.pageAccess)).toBe(false);
    expect(canOperateSalesInvoices(g.user, g.can, g.pageAccess)).toBe(false);
  });

  it("OFFICE operates both — nothing is taken from the people whose job it is", () => {
    const g = gate(
      u({ position_name: "Operation Executive", department_name: "Operation Department" }),
      { "scm.sales.delivery": "edit", "scm.sales.invoices": "full" },
    );
    expect(canOperateDeliveryOrders(g.user, g.can, g.pageAccess)).toBe(true);
    expect(canOperateSalesInvoices(g.user, g.can, g.pageAccess)).toBe(true);
  });

  it("`view` is not enough for a non-Sales user either — writes need edit", () => {
    const g = gate(
      u({ position_name: "Operation Executive", department_name: "Operation Department" }),
      { "scm.sales.delivery": "view", "scm.sales.invoices": "view" },
    );
    expect(canOperateDeliveryOrders(g.user, g.can, g.pageAccess)).toBe(false);
    expect(canOperateSalesInvoices(g.user, g.can, g.pageAccess)).toBe(false);
  });

  it("the `*` wildcard always passes — the owner is never narrowed", () => {
    const g = gate(
      u({ permissions: ["*"], position_name: "Sales Director", department_name: "Sales Department" }),
      {},
      true,
    );
    expect(canOperateDeliveryOrders(g.user, g.can, g.pageAccess)).toBe(true);
    expect(canOperateSalesInvoices(g.user, g.can, g.pageAccess)).toBe(true);
  });
});

/**
 * Owner 2026-12-10: who may open a project is the member page's "Can open
 * projects" tick, not a rule on Role, Title or email. The solo organizer (owner
 * 2026-09-18, "BD, owner, weisiang only") follows the same people, now the tick.
 */
describe("canCreateEvent / canSeeSoloOrganizer follow the tick", () => {
  it("passes a member ticked Can open projects, whatever their Role or Title", () => {
    const ticked = u({ role_name: "Sales Person", position_name: "Sales Executive", can_create_projects: true });
    expect(canCreateEvent(ticked)).toBe(true);
    expect(canSeeSoloOrganizer(ticked)).toBe(true);
  });

  it("the old rule no longer opens it: a BD role, the Owner title or the named email without the tick", () => {
    for (const user of [
      u({ role_name: "BD Exec", position_name: "Operation Executive" }),
      u({ role_name: "Owner", position_name: "Owner", permissions: ["*"] }),
      u({ email: "WeiSiang329@gmail.com", role_name: "Super Admin", position_name: "Managing Director" }),
    ]) {
      expect(canCreateEvent(user)).toBe(false);
      expect(canSeeSoloOrganizer(user)).toBe(false);
    }
  });

  it("a wildcard is not the tick, and an unticked or missing user is refused", () => {
    expect(canCreateEvent(u({ role_name: "Super Admin", position_name: "Super Admin", permissions: ["*"] }))).toBe(false);
    expect(canCreateEvent(u({ can_create_projects: false }))).toBe(false);
    expect(canCreateEvent(null)).toBe(false);
    expect(canSeeSoloOrganizer(null)).toBe(false);
  });
});

describe("canChangeProjectCreators", () => {
  const ticked = u({ id: 7, permissions: ["*"], can_create_projects: true });

  it("someone ticked who manages members may change another member", () => {
    expect(canChangeProjectCreators(ticked, true, 8)).toBe(true);
  });

  it("never on their own account", () => {
    expect(canChangeProjectCreators(ticked, true, 7)).toBe(false);
  });

  it("not without managing members, and not without the tick even with full access", () => {
    expect(canChangeProjectCreators(ticked, false, 8)).toBe(false);
    expect(canChangeProjectCreators(u({ id: 9, permissions: ["*"] }), true, 8)).toBe(false);
    expect(canChangeProjectCreators(null, true, 8)).toBe(false);
  });
});
