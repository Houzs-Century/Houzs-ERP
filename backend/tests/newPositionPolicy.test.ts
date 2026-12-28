import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createPositionPolicy, policyForNewPosition } from "../src/services/newPositionPolicy";
import { loadPositionPolicyRow } from "../src/services/positionPolicyRows";
import { resolvePositionPolicy } from "../src/services/positionPolicy";
import { getPmsRole, isDirectorUser, isProductCostViewer, isSalesDirectorUser, isSalesUser } from "../src/services/pmsAccess";
import { isCrewScopedUser, isDefectReviewerPosition } from "../src/services/projectGates";
import type { AuthUser } from "../src/services/auth";

const NAMES = [
  "Super Admin", "Owner", "Managing Director", "Finance Manager", "Sales Director", "Sales Executive", "Sales Marketing",
  "Purchasing", "Procurement/Purchasing", "Logistics", "Logistic Admin", "Operation Manager", "Driver", "Helper",
  "Outsource Transporter", "Storekeeper", "Storekeeper Supervisor", "Warehouse Crew JB", "Calendar Viewer", "Clerk",
];
const DEPARTMENTS = [null, "Operation Department", "Sales Department"];

const answers = (u: Record<string, unknown>) => {
  const owner = /^(super admin|owner|managing director)$/i.test(String(u.position_name));
  const user = { id: 5, permissions_set: new Set<string>(owner ? ["*"] : []), ...u } as unknown as AuthUser;
  return [
    getPmsRole(user, { pic_id: null }), isDirectorUser(user), isProductCostViewer(user), isSalesUser(user),
    isSalesDirectorUser(user), isCrewScopedUser(user), isDefectReviewerPosition(user),
  ];
};

describe("a new position keeps what its name and department say today", () => {
  /* The row follows the seeded rows where the name rules disagreed with each other: Procurement/Purchasing is
     purchasing on a project, and in a Sales department the title is Sales exactly when its pages are. */
  it.each(NAMES.flatMap((n) => DEPARTMENTS.map((d) => [n, d] as const)))("%s in %s", (position_name, department_name) => {
    const input = { position_name, department_name };
    const row = policyForNewPosition(1, position_name, department_name)!;
    if (row.cohort !== "god") expect(resolvePositionPolicy(input, row)).toEqual(resolvePositionPolicy(input));
    const [role, director, cost, sales, salesDirector, ...rest] = answers({ ...input, position_policy: row });
    const [byName, directorByName, costByName, salesByName, salesDirectorByName, ...restByName] = answers(input);
    expect([director, cost, salesDirector, ...rest]).toEqual([directorByName, costByName, salesDirectorByName, ...restByName]);
    if (department_name !== "Sales Department") {
      expect(sales).toBe(salesByName);
      if (position_name !== "Procurement/Purchasing") expect(role).toBe(byName);
    } else expect(sales).toBe(row.cohort === "sales");
  });

  it("is stored with the position, so a renamed department changes nothing", async () => {
    await env.DB.prepare("INSERT OR IGNORE INTO departments (id, name) VALUES (9201, 'ZZ Stores')").run();
    await env.DB.prepare("INSERT OR IGNORE INTO positions (id, slug, name) VALUES (9201, 'zz-9201', 'ZZ Assistant')").run();
    await createPositionPolicy(env, 9201, "ZZ Assistant", 9201);
    const row = await loadPositionPolicyRow(env, 9201);
    expect(row).toMatchObject({ cohort: "full" });
    expect(isSalesUser({ position_name: "ZZ Assistant", department_name: "After Sales", position_policy: row } as unknown as AuthUser)).toBe(false);
  });

  it("the create route writes it", () => {
    const src = Object.values(import.meta.glob("../src/routes/positions.ts", { query: "?raw", import: "default", eager: true }))[0] as string;
    expect(src).toContain("await createPositionPolicy(c.env, inserted[0]!.id, name, body.department_id ?? null);");
  });
});
