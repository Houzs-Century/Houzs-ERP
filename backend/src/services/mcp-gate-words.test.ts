import { describe, expect, it } from "vitest";
import { gateWords } from "./mcp-gate-words";
import catalog from "./mcp-write-catalog.json";

describe("the access a change needs, in words", () => {
  it("uses the names the ERP itself shows", () => {
    expect(gateWords({ kind: "requirePermission", args: ["service_cases.approve"] })).toBe('the permission "Approve service cost" (Service Cases)');
    expect(gateWords({ kind: "scmAreaGuard", args: ["scm.sales.orders"] })).toBe('edit access to "Sales Orders"');
    expect(gateWords({ kind: "requireHrRead", args: [] })).toBe("access to the employee records");
  });

  it("no catalogued gate shows a code name", () => {
    const routes = (Array.isArray(catalog) ? catalog : (catalog as unknown as { routes: unknown[] }).routes) as { gates: { kind: string; args: string[] }[] }[];
    const said = new Set(routes.flatMap((r) => r.gates.map(gateWords)));
    expect([...said].filter((t) => /require[A-Z]|Guard|[a-z]_[a-z]|[a-z]\.[a-z]/.test(t))).toEqual([]);
  });
});
