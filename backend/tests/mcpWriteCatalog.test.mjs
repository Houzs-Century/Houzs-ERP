import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyOverride, ARCHIVE_AS_REMOVE, INSERTS_ROWS, PRUNES_ROWS, beforeReader, DELETE_REASON, DELETE_WORDS, hardNever, heuristicTier, moduleOf, parseGates } from "../scripts/lib/mcp-write-catalog.mjs";
import { ARCHIVE_AS_REMOVE as RUNTIME_ARCHIVE_AS_REMOVE, DELETE_REASON as RUNTIME_DELETE_REASON, DELETE_WORDS as RUNTIME_DELETE_WORDS } from "../src/services/mcp-route-catalog";
import { catalogDrift } from "../scripts/lib/mcp-write-catalog-build.mjs";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("AI Connector write catalog (owner 2026-12-13)", () => {
  it("has every POST / PUT / PATCH / DELETE route: a new write route fails until the catalog is regenerated", () => {
    const r = spawnSync(process.execPath, [path.join(backendRoot, "scripts", "gen-mcp-write-catalog.mjs"), "--check"], { encoding: "utf8" });
    expect(r.stderr + r.stdout).toContain("is current");
    expect(r.status).toBe(0);
  }, 60_000);

  it("coverage (2026-12-15): every open route has a catalogued body and a before-reader, or is listed in mcp-write-gaps.json with why", async () => {
    const { readFileSync } = await import("node:fs");
    const read = (f) => JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", f), "utf8"));
    const routes = read("src/services/mcp-write-catalog.json").routes;
    const listed = read("scripts/mcp-write-gaps.json").routes;
    const gaps = routes.filter((r) => r.tier !== "never" && (r.body === null || (r.path.includes(":") && !r.before))).map((r) => `${r.method} ${r.path}`);
    expect(gaps.filter((k) => !(typeof listed[k] === "string" && listed[k].length > 20)), "a gap with no documented reason").toEqual([]);
    expect(Object.keys(listed).filter((k) => !gaps.includes(k)), "listed but no longer a gap: remove it").toEqual([]);
    for (const k of ["PATCH /api/scm/mfg-sales-orders/:docNo/items/:itemId", "PATCH /api/scm/mfg-sales-orders/:docNo/status", "POST /api/scm/mfg-purchase-orders/:id/items", "PATCH /api/scm/delivery-orders-mfg/:id", "PUT /api/scm/delivery-orders-mfg/:id/crew", "POST /api/scm/grns", "PATCH /api/scm/grns/:id/items/:itemId", "PATCH /api/scm/consignment-orders/:docNo", "POST /api/scm/consignment-returns", "PATCH /api/scm/suppliers/:id", "POST /api/meetings/meetings", "PATCH /api/meetings/meetings/:id"]) expect(gaps, k).not.toContain(k);
  });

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
    expect(RUNTIME_ARCHIVE_AS_REMOVE.source).toBe(ARCHIVE_AS_REMOVE.source);
  });

  it("review 2026-12-15: integrations, pushes, mail sends and notes are never and an override cannot lift them; decisions, access and money paths are high", () => {
    const auth = "AUTHENTICATED_MIDDLEWARE";
    const t = (method, path, body = []) => heuristicTier({ method, path, auth, binary: false, body }).tier;
    expect(t("PUT", "/api/scm/anything/settings", ["url"])).toBe("never");
    expect(t("PUT", "/api/scm/anything/settings", ["apiKey"])).toBe("never");
    expect(t("POST", "/api/scm/anything/mail", ["to", "bcc"])).toBe("never");
    expect(t("POST", "/api/scm/anything/:id/resync")).toBe("never");
    expect(t("POST", "/api/scm/anything/:id/share-link")).toBe("never");
    expect(t("POST", "/api/anything/:id/review", ["decision"])).toBe("high");
    expect(t("PATCH", "/api/anything/:id", ["assignedUserId"])).toBe("high");
    expect(t("PATCH", "/api/anything/:id", ["decision"])).toBe("high");
    expect(t("POST", "/api/anything/:id/:act{cancel|start}")).toBe("high");
    expect(t("POST", "/api/anything/:id/revert")).toBe("high");
    expect(t("POST", "/api/anything/:id/unsubmit")).toBe("high");
    expect(t("PATCH", "/api/anything/:id", ["note"])).toBe("normal");
    for (const path of ["/api/scm/venture-portal-feed/connection", "/api/mail-center/compose", "/api/assr/:id/notes", "/api/assr/attachments/:attId/archive"]) {
      expect(applyOverride({ method: "POST", path, tier: "normal", reason: "" }, { tier: "normal", reason: "reviewed" }).tier).toBe("never");
    }
    expect(hardNever({ method: "PATCH", path: "/api/scm/mfg-sales-orders/:docNo", body: ["note"] })).toBeNull();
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

describe("newLists only where the handler inserts and prunes nothing (re-review of #6516 at aa67ff3b6)", () => {
  it("knows an insert from a prune", () => {
    expect(INSERTS_ROWS.test("await sb.from('x').insert(rows)")).toBe(true);
    expect(INSERTS_ROWS.test("sb.rpc('pos_sofa_combo_insert', {})")).toBe(true);
    expect(PRUNES_ROWS.test("sb.from('pos_items').update({ is_active: false }).not('category', 'in', cats)")).toBe(true);
    expect(PRUNES_ROWS.test("UPDATE addons SET active = 0 WHERE code NOT IN (?)")).toBe(true);
    expect(PRUNES_ROWS.test("sb.from('so').select('id').not('status', 'in', DEAD)")).toBe(false);
    expect(PRUNES_ROWS.test("`codes are not in the product catalog`")).toBe(false);
  });

  it("flags keep-categories and special-addons save as pruning, and every declared newLists route inserts and prunes nothing", () => {
    const r = spawnSync(process.execPath, [path.join(backendRoot, "scripts", "gen-mcp-write-catalog.mjs"), "--rows"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const rows = JSON.parse(r.stdout);
    const row = (k) => rows.find((x) => `${x.method} ${x.path}` === k);
    expect(row("POST /api/pos-admin/items/keep-categories").prunes).toBe(true);
    expect(row("POST /api/scm/special-addons/save").prunes).toBe(true);
    const declared = rows.filter((x) => x.newLists?.length && x.tier !== "never");
    expect(declared.length).toBeGreaterThan(10);
    for (const x of declared) expect([x.inserts, x.prunes], `${x.method} ${x.path}`).toEqual([true, false]);
    for (const x of rows.filter((y) => y.tier !== "never" && y.method === "POST" && !y.path.includes(":"))) expect(x.prunes, `${x.method} ${x.path}`).toBe(false);
  }, 120_000);
});
