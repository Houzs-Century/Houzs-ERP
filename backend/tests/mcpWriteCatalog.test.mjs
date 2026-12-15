import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyOverride, beforeReader, DELETE_REASON, DELETE_WORDS, heuristicTier, moduleOf, parseGates } from "../scripts/lib/mcp-write-catalog.mjs";
import { DELETE_REASON as RUNTIME_DELETE_REASON, DELETE_WORDS as RUNTIME_DELETE_WORDS } from "../src/services/mcp-route-catalog";
import { catalogDrift } from "../scripts/lib/mcp-write-catalog-build.mjs";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("AI Connector write catalog (owner 2026-12-13)", () => {
  it("has every POST / PUT / PATCH / DELETE route: a new write route fails until the catalog is regenerated", () => {
    const r = spawnSync(process.execPath, [path.join(backendRoot, "scripts", "gen-mcp-write-catalog.mjs"), "--check"], { encoding: "utf8" });
    expect(r.stderr + r.stdout).toContain("is current");
    expect(r.status).toBe(0);
  }, 60_000);

  it("reports a missing and a removed route by name", () => {
    const d = catalogDrift({ routes: [{ method: "POST", path: "/api/old" }] }, { routes: [{ method: "PATCH", path: "/api/new/:id" }] });
    expect(d).toEqual({ missing: ["PATCH /api/new/:id"], extra: ["POST /api/old"] });
  });

  it("tiers: sign-in, uploads and every delete never; cancel and money high; an ordinary edit normal", () => {
    const auth = "AUTHENTICATED_MIDDLEWARE";
    expect(heuristicTier({ method: "POST", path: "/api/auth/login", auth: "NO_STATIC_AUTH_GATE", binary: false }).tier).toBe("never");
    expect(heuristicTier({ method: "POST", path: "/api/mcp-admin/admin/actions", auth, binary: false }).tier).toBe("never");
    expect(heuristicTier({ method: "PUT", path: "/api/assr/:id/attachments", auth, binary: true }).tier).toBe("never");
    expect(heuristicTier({ method: "DELETE", path: "/api/scm/suppliers/:id", auth, binary: false })).toEqual({ tier: "never", reason: "delete is never offered through the AI connector" });
    expect(heuristicTier({ method: "POST", path: "/api/scm/credit-notes/:id/allocations/:allocationId/remove", auth, binary: false }).tier).toBe("never");
    expect(heuristicTier({ method: "POST", path: "/api/scm/payment-vouchers/:id/post", auth, binary: false }).tier).toBe("high");
    expect(heuristicTier({ method: "PATCH", path: "/api/scm/mfg-sales-orders/:docNo/cancel", auth, binary: false }).tier).toBe("high");
    expect(heuristicTier({ method: "PATCH", path: "/api/scm/mfg-sales-orders/:docNo", auth, binary: false }).tier).toBe("normal");
  });

  it("no delete, ever (owner 2026-12-15): a reviewed override cannot turn a delete on, and the generator and the run-time check use the same words", () => {
    const ov = applyOverride({ method: "DELETE", path: "/api/scm/suppliers/:id", tier: "high", reason: "delete" }, { tier: "normal", reason: "reviewed" });
    expect(ov).toMatchObject({ tier: "never", reason: DELETE_REASON });
    const rm = applyOverride({ method: "POST", path: "/api/pos-admin/items/remove", tier: "never", reason: DELETE_REASON }, { tier: "high" });
    expect(rm.tier).toBe("never");
    expect(RUNTIME_DELETE_WORDS).toEqual(DELETE_WORDS);
    expect(RUNTIME_DELETE_REASON).toBe(DELETE_REASON);
  });

  it("modules, gates and the before-read", () => {
    expect(moduleOf("/api/scm/mfg-sales-orders/:docNo")).toBe("sales-orders");
    expect(moduleOf("/api/assr/:id")).toBe("service-cases");
    expect(parseGates('auth + requireScmAccess + scmAreaGuard("scm.sales.orders", { writeLevel: "view" }) + requirePermission("x.y")')).toEqual([
      { kind: "requireScmAccess", args: [] },
      { kind: "scmAreaGuard", args: ["scm.sales.orders"], writeLevel: "view" },
      { kind: "requirePermission", args: ["x.y"] },
    ]);
    // A gate whose options nest deeper than one paren (main 2026-12-15, stock-transfers writeBypass) keeps its area.
    expect(
      parseGates('auth + scmAreaGuard("scm.warehouse.transfers", { writeBypass: (c) => c.req.method === "POST" && (c.req.path.endsWith("/acknowledge") && can(c.get("user"))) })'),
    ).toEqual([{ kind: "scmAreaGuard", args: ["scm.warehouse.transfers"], writeBypass: true }]);
    const gets = new Set(["/api/scm/mfg-purchase-orders/:poId", "/api/assr/:id{[0-9]+}"]);
    expect(beforeReader("/api/scm/mfg-purchase-orders/:id/confirm", gets)).toBe("/api/scm/mfg-purchase-orders/:id");
    expect(beforeReader("/api/assr/:id/items/:itemId", gets)).toBe("/api/assr/:id");
    expect(beforeReader("/api/scm/suppliers", gets)).toBeNull();
  });
});
