import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyOverride, ARCHIVE_AS_REMOVE, INSERTS_ROWS, MUST_NEVER_OPEN, OVERWRITES_ROWS, PRUNES_ROWS, REMOVES_ROWS, beforeReader, DELETE_REASON, DELETE_WORDS, hardNever, heuristicTier, moduleOf, parseGates } from "../scripts/lib/mcp-write-catalog.mjs";
import { ARCHIVE_AS_REMOVE as RUNTIME_ARCHIVE_AS_REMOVE, DELETE_REASON as RUNTIME_DELETE_REASON, DELETE_WORDS as RUNTIME_DELETE_WORDS, MUST_NEVER_OPEN as RUNTIME_MUST_NEVER_OPEN } from "../src/services/mcp-route-catalog";
import { catalogDrift } from "../scripts/lib/mcp-write-catalog-build.mjs";
import { matchRoute } from "../src/services/mcp-route-catalog";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("AI Connector write catalog (owner 2026-12-13)", () => {
  it("has every POST / PUT / PATCH / DELETE route: a new write route fails until the catalog is regenerated", () => {
    const r = spawnSync(process.execPath, [path.join(backendRoot, "scripts", "gen-mcp-write-catalog.mjs"), "--check"], { encoding: "utf8" });
    expect(r.stderr + r.stdout).toContain("is current");
    expect(r.status).toBe(0);
  }, 60_000);

  it("an open route whose handler reads a body has a catalogued body: an empty list would make it look open while the AI can send nothing (audit 2026-12-17)", () => {
    const r = spawnSync(process.execPath, [path.join(backendRoot, "scripts", "gen-mcp-write-catalog.mjs"), "--rows"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    expect(r.status, r.stderr).toBe(0);
    const rows = JSON.parse(r.stdout);
    expect(rows.filter((x) => x.readsBody).length).toBeGreaterThan(100);
    const unusable = rows.filter((x) => x.tier !== "never" && x.readsBody && Array.isArray(x.body) && x.body.length === 0 && !(x.types && Object.keys(x.types).length)).map((x) => `${x.method} ${x.path}`);
    expect(unusable).toEqual([]);
  }, 60_000);

  it("a department is created, renamed or taken away only with the owner's own Approve (opened 2026-12-22; it sets the access of every Title in it)", () => {
    for (const [method, path] of [["POST", "/api/departments"], ["PATCH", "/api/departments/7"], ["DELETE", "/api/departments/7"]]) {
      const r = matchRoute(method, path)?.route;
      expect([r?.tier, r?.opened], `${method} ${path}`).toEqual(["high", true]);
    }
  });

  it("coverage (2026-12-15): every open route has a catalogued body and a before-reader, or is listed in mcp-write-gaps.json with why", async () => {
    const { readFileSync } = await import("node:fs");
    const read = (f) => JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", f), "utf8"));
    const routes = read("src/services/mcp-write-catalog.json").routes;
    const listed = read("scripts/mcp-write-gaps.json").routes;
    /* An opened removal is covered by its own `removes` page instead of a before-reader: that page is what shows the
       person the row before it goes (owner 2026-12-22). */
    const removal = (r) => r.method === "DELETE" || Boolean(r.removes);
    const gaps = routes.filter((r) => r.tier !== "never" && ((r.body === null && !removal(r)) || (r.path.includes(":") && !r.before && !r.removes))).map((r) => `${r.method} ${r.path}`);
    expect(gaps.filter((k) => !(typeof listed[k] === "string" && listed[k].length > 20)), "a gap with no documented reason").toEqual([]);
    expect(Object.keys(listed).filter((k) => !gaps.includes(k)), "listed but no longer a gap: remove it").toEqual([]);
    for (const k of ["PATCH /api/scm/mfg-sales-orders/:docNo/items/:itemId", "PATCH /api/scm/mfg-sales-orders/:docNo/status", "POST /api/scm/mfg-purchase-orders/:id/items", "PATCH /api/scm/delivery-orders-mfg/:id", "PUT /api/scm/delivery-orders-mfg/:id/crew", "POST /api/scm/grns", "PATCH /api/scm/grns/:id/items/:itemId", "PATCH /api/scm/consignment-orders/:docNo", "POST /api/scm/consignment-returns", "PATCH /api/scm/suppliers/:id", "POST /api/meetings/meetings", "PATCH /api/meetings/meetings/:id"]) expect(gaps, k).not.toContain(k);
  });

  it("reports a missing and a removed route by name", () => {
    const d = catalogDrift({ routes: [{ method: "POST", path: "/api/old" }] }, { routes: [{ method: "PATCH", path: "/api/new/:id" }] });
    expect(d).toEqual({ missing: ["PATCH /api/new/:id"], extra: ["POST /api/old"], changed: [] });
  });

  it("reports a route whose fields moved, so the AI's list of fields cannot fall behind the handler", () => {
    const was = { method: "PATCH", path: "/api/a/:id", body: ["name", "notes"], tier: "normal" };
    expect(catalogDrift({ routes: [was] }, { routes: [{ ...was, body: null }] }).changed).toEqual(["PATCH /api/a/:id (body)"]);
    expect(catalogDrift({ routes: [was] }, { routes: [{ ...was }] }).changed).toEqual([]);
  });

  it("reads the fields of an edit form made from a create form with patchOf", () => {
    const committed = JSON.parse(fs.readFileSync(path.join(backendRoot, "src", "services", "mcp-write-catalog.json"), "utf8"));
    const body = (p) => committed.routes.find((r) => r.method === "PATCH" && r.path === p)?.body;
    expect(body("/api/scm/delivery-rate-cards/areas/:areaId")).toEqual(["name", "sortOrder", "towns"]);
    expect(body("/api/scm/special-addons/:id")).toContain("sellingPriceSen");
  });

  it("tiers: sign-in, uploads and an unopened delete never; cancel and money high; an ordinary edit normal", () => {
    const auth = "AUTHENTICATED_MIDDLEWARE";
    expect(heuristicTier({ method: "POST", path: "/api/auth/login", auth: "NO_STATIC_AUTH_GATE", binary: false }).tier).toBe("never");
    expect(heuristicTier({ method: "POST", path: "/api/mcp-admin/admin/actions", auth, binary: false }).tier).toBe("never");
    expect(heuristicTier({ method: "PUT", path: "/api/assr/:id/attachments", auth, binary: true }).tier).toBe("never");
    expect(heuristicTier({ method: "DELETE", path: "/api/scm/suppliers/:id", auth, binary: false })).toEqual({ tier: "never", reason: DELETE_REASON });
    expect(heuristicTier({ method: "POST", path: "/api/scm/credit-notes/:id/allocations/:allocationId/remove", auth, binary: false }).tier).toBe("never");
    expect(heuristicTier({ method: "POST", path: "/api/scm/payment-vouchers/:id/post", auth, binary: false }).tier).toBe("high");
    expect(heuristicTier({ method: "PATCH", path: "/api/scm/mfg-sales-orders/:docNo/cancel", auth, binary: false }).tier).toBe("high");
    expect(heuristicTier({ method: "PATCH", path: "/api/scm/mfg-sales-orders/:docNo", auth, binary: false }).tier).toBe("normal");
  });

  it("a removal is on only where the owner opened that one route by name, and never above high (owner 2026-12-22)", () => {
    const shut = applyOverride({ method: "DELETE", path: "/api/scm/suppliers/:id", tier: "high", reason: "delete" }, { tier: "normal", reason: "reviewed" });
    expect(shut).toMatchObject({ tier: "never", reason: DELETE_REASON });
    const opened = applyOverride({ method: "DELETE", path: "/api/scm/suppliers/:id/bindings/:bindingId", tier: "never", reason: DELETE_REASON }, { open: true, removes: { page: "/api/scm/suppliers/:id", list: "bindings" } });
    expect([opened.tier, opened.opened]).toEqual(["high", true]);
    const lowered = applyOverride({ method: "DELETE", path: "/api/scm/suppliers/:id/bindings/:bindingId", tier: "never", reason: DELETE_REASON }, { open: true, tier: "normal" });
    expect(lowered.tier, "an opened removal may not be lowered below high").not.toBe("normal");
    const noted = applyOverride({ method: "PATCH", path: "/api/zz/:id", tier: "never", reason: "x" }, { open: true, reason: "a note for the next reviewer" });
    expect(noted.reason, "why it was once shut never reaches the card").toBeUndefined();
    expect(applyOverride({ method: "PATCH", path: "/api/zz/:id", tier: "never", reason: "x" }, { open: true, reason: "a note", cardReason: "it changes a cashier's record" }).reason).toBe("it changes a cashier's record");
    expect(RUNTIME_DELETE_WORDS).toEqual(DELETE_WORDS);
    expect(RUNTIME_DELETE_REASON).toBe(DELETE_REASON);
    expect(RUNTIME_ARCHIVE_AS_REMOVE.source).toBe(ARCHIVE_AS_REMOVE.source);
  });

  it("the never-open list stays shut whatever an override says, and the generator and the run time use the same list (owner 2026-12-22)", () => {
    expect(RUNTIME_MUST_NEVER_OPEN.map((re) => re.source)).toEqual(MUST_NEVER_OPEN.map(([re]) => re.source));
    for (const path of ["/api/auth/login", "/api/users/7/impersonate", "/api/mcp-admin/admin/switches", "/api/agents/feedback/7/retire", "/api/pos-admin/device/register", "/api/scm/autocount-outbox/archive", "/api/users/7/totp/disable", "/api/pos/pin-login"]) {
      const out = applyOverride({ method: "POST", path, tier: "never", reason: "shut" }, { open: true });
      expect([out.tier, out.opened], path).toEqual(["never", undefined]);
    }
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

  it("round 3: catches the eight missed prune forms, and leaves their safe look-alikes alone", () => {
    const removes = [
      "const gone = existing.filter((e) => !keep.has(e.id)).map((e) => e.id); await sb.from('x').delete().in('id', gone);",
      "DELETE FROM pos_items WHERE category <> ALL ($1)",
      "await sb.from('addons').update({ status: 'inactive' }).eq('id', id)",
      "await sb.from('addons').update({ deleted_at: new Date().toISOString() }).eq('id', id)",
      "await sb.from('items').update({ active: true }).filter('id', 'not.in', `(${ids})`)",
      "await db.update(items).set({ isActive: false })",
    ];
    for (const src of removes) expect(REMOVES_ROWS.test(src), src).toBe(true);
    const overwrites = [
      "await sb.from('model_free_gifts').update({ gifts: body.gifts }).eq('model_id', id)",
      "await sb.from('supplier_scan_codes').upsert(rows, { onConflict: 'company_id,code_key' })",
    ];
    for (const src of overwrites) expect(OVERWRITES_ROWS.test(src), src).toBe(true);
    const safe = [
      "await sb.from('x').delete().eq('id', h.id)",
      "type Row = { deleted_at: string | null }",
      "deletedAt: r.deleted_at,",
      "SET removed_at = NULL WHERE id = ?",
      "await sb.from('po').update(patch).eq('id', poId).not('status', 'in', DEAD)",
      "await sb.from('fabric_library').upsert(row, { onConflict: 'id', ignoreDuplicates: true })",
      "await sb.from('stock_allocation_recompute_queue').upsert({ so: 1 })",
      "const c = { category: key, active: 0, off: 0 };",
    ];
    for (const src of safe) expect(PRUNES_ROWS.test(src), src).toBe(false);
  });

  it("flags keep-categories and special-addons save as pruning, and every declared newLists route inserts and prunes nothing", () => {
    const r = spawnSync(process.execPath, [path.join(backendRoot, "scripts", "gen-mcp-write-catalog.mjs"), "--rows"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const rows = JSON.parse(r.stdout);
    const row = (k) => rows.find((x) => `${x.method} ${x.path}` === k);
    expect(row("POST /api/pos-admin/items/keep-categories").prunes).toBe(true);
    expect(row("POST /api/scm/special-addons/save").prunes).toBe(true);
    const declared = rows.filter((x) => x.newLists?.length && x.tier !== "never");
    expect(declared.length).toBeGreaterThan(10);
    const reviewed = JSON.parse(fs.readFileSync(path.join(backendRoot, "scripts", "mcp-write-overrides.json"), "utf8")).routes;
    for (const x of declared) expect([x.inserts, x.prunes && !reviewed[`${x.method} ${x.path}`]?.prunesReviewed], `${x.method} ${x.path}`).toEqual([true, false]);
    expect(Object.entries(reviewed).filter(([, v]) => v.prunesReviewed).map(([k]) => k).sort()).toEqual(["POST /api/scm/ap-invoices", "POST /api/scm/mfg-purchase-orders/from-sos", "POST /api/scm/mfg-sales-orders", "POST /api/scm/mfg-sales-orders/:docNo/items", "POST /api/scm/payment-vouchers"]);
    const reviewedRemoves = {
      "POST /api/scm/pwp-codes/reserve": "releases the caller's own surplus reserved codes",
      "POST /api/scm/mfg-sales-orders": "releases the caller's own reserved promo codes for the cart",
      "POST /api/scm/accounting/cash-vouchers/link": "rolls back the claims it just made when the link fails",
      "POST /api/scm/accounting/previous-payments/undo": "an undo (reversal), high",
      "POST /api/scm/lorry-routes/day": "recomputes derived day routes and drops the stale computed ones",
      "POST /api/scm/purchase-invoices/from-consignment-sold": "drops billing marks whose invoice was cancelled",
    };
    const removing = rows.filter((y) => y.tier !== "never" && !y.opened && y.method === "POST" && !y.path.includes(":") && y.removesRows).map((y) => `${y.method} ${y.path}`);
    expect(removing.sort()).toEqual(Object.keys(reviewedRemoves).sort());
  }, 120_000);
});
