import { describe, expect, it } from "vitest";
import matrix from "../../../docs/generated/route-capability-matrix.csv?raw";
import { serviceKeyAllows } from "./serviceKeyScope";

describe("what a system's key may call", () => {
  it.each([
    ["GET", "/api/companies"], ["GET", "/api/users"], ["GET", "/api/users/12/companies"], ["POST", "/api/connect/payments"],
  ])("both keys keep Houzs Connect's own calls: %s %s", (m, p) => {
    expect(serviceKeyAllows("connect", m, p)).toBe(true);
    expect(serviceKeyAllows("shared", m, p)).toBe(true);
  });

  it.each([
    ["GET", "/api/scm/suppliers"], ["GET", "/api/users/12"], ["DELETE", "/api/users/12"], ["PUT", "/api/users/12/companies"],
    ["GET", "/api/connect/payments"], ["POST", "/api/companies"], ["GET", "/api/mcp-admin/admin/x"],
  ])("Connect's key does nothing else: %s %s", (m, p) => {
    expect(serviceKeyAllows("connect", m, p)).toBe(false);
  });

  it("the shared key still reads what the deploy check reads", () => {
    expect(serviceKeyAllows("shared", "GET", "/api/scm/suppliers")).toBe(true);
    expect(serviceKeyAllows("shared", "GET", "/api/scm/mrp-lead-times")).toBe(true);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("the shared key changes nothing: %s", (m) => {
    for (const p of ["/api/scm/suppliers", "/api/mcp-admin/admin/switch-plan", "/api/users/1/impersonate", "/api/roles/1"]) {
      expect(serviceKeyAllows("shared", m, p), p).toBe(false);
    }
  });

  it.each(["/api/mcp-admin", "/api/mcp-admin/admin/x", "/api/users/1", "/api/roles", "/api/hr/payroll", "/api/scm/hr/profiles", "/api/scm/staff", "/api/scm/entity-audit-log/so/1", "/api/inbox", "/api/mail-center/threads", "/api/audit", "/api/ROLES", "/api/scm/../roles", "/api/%72oles", "/api//roles"])(
    "the shared key does not read %s", (p) => {
      expect(serviceKeyAllows("shared", "GET", p)).toBe(false);
    });

  it("the shared key reads no path that names a history, wherever it sits", () => {
    const paths = matrix.split("\n").flatMap((line) => {
      const [method, path] = line.split(",");
      return method === "GET" && path?.startsWith("/api/") ? [path] : [];
    });
    const histories = paths.filter((p) => /audit|histor|revision|activity$|timeline|change-log|-changes$|\/changes$|corrections$|overrides$|amendment/i.test(p));
    expect(histories.length).toBeGreaterThan(20);
    expect(histories.filter((p) => serviceKeyAllows("shared", "GET", p))).toEqual([]);
  });

  it.each(["/api/scm/mfg-sales-orders", "/api/scm/mfg-sales-orders/ZZ-1", "/api/scm/logistic-overview", "/api/scm/inventory", "/api/projects/calendar/events"])(
    "a path with no history in its name stays readable: %s", (p) => {
      expect(serviceKeyAllows("shared", "GET", p)).toBe(true);
    });
});
