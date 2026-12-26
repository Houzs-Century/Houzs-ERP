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

  it("the shared key reads what the deploy and staging smoke checks read", () => {
    expect(serviceKeyAllows("shared", "GET", "/api/scm/suppliers")).toBe(true);
    expect(serviceKeyAllows("shared", "GET", "/api/scm/mrp-lead-times")).toBe(true);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("the shared key changes nothing: %s", (m) => {
    for (const p of ["/api/scm/suppliers", "/api/mcp-admin/admin/switch-plan", "/api/users/1/impersonate", "/api/roles/1"]) {
      expect(serviceKeyAllows("shared", m, p), p).toBe(false);
    }
  });

  it("of every GET route the app has, the shared key reads the two smoke paths and Connect's two lists — nothing else", () => {
    const paths = matrix.split("\n").flatMap((line) => {
      const parts = line.split(",");
      return parts.length >= 2 && parts[0] === "GET" && parts[1].startsWith("/api/") ? [parts[1]] : [];
    });
    expect(paths.length).toBeGreaterThan(800);
    const allowed = [...new Set(paths.filter((p) => serviceKeyAllows("shared", "GET", p)))].sort();
    expect(allowed).toEqual(["/api/companies", "/api/scm/mrp-lead-times", "/api/scm/suppliers", "/api/users"]);
  });

  it.each(["/api/SCM/suppliers", "/api/scm/suppliers/extra", "/api/scm/%73uppliers", "/api//scm/suppliers", "/api/scm/../scm/suppliers", "/api/auth/me"])(
    "tricks and near-misses are refused: %s", (p) => {
      expect(serviceKeyAllows("shared", "GET", p)).toBe(false);
    });
});
