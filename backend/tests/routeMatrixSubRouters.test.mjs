// The route inventory follows a mounted route file's own `.route(prefix, imported)` mounts
// (owner 2026-12-17: the AI Connector's work-area routers in routes/mcpAdmin-*.ts are mounted that way).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const csv = fs.readFileSync(path.join(backend, "..", "docs", "generated", "route-capability-matrix.csv"), "utf8").split("\n");
const catalog = JSON.parse(fs.readFileSync(path.join(backend, "src", "services", "mcp-write-catalog.json"), "utf8")).routes;
const rowOf = (method, p) => csv.find((l) => l.startsWith(`${method},${p},`));

test("a work-area slot route is in the matrix under the parent's prefix, from its own file", () => {
  for (const method of ["GET", "POST"]) {
    const row = rowOf(method, "/api/mcp-admin/admin/switch-plan");
    assert.ok(row, `${method} switch-plan missing from the matrix`);
    assert.match(row, /AUTHENTICATED_MIDDLEWARE/);
    assert.ok(row.endsWith("backend/src/routes/mcpAdmin-write.ts"));
  }
});

test("a sub-router keeps the gates its parent applied before mounting it", () => {
  assert.match(rowOf("GET", "/api/admin/health/jobs") ?? "", /requireItPages\(\)/);
  assert.match(rowOf("POST", "/api/scm/mfg-products/merge/apply") ?? "", /supabaseAuth \+ requireHouzsPerm\(MERGE_PERMISSION\)/);
});

test("the slot route and the newly inventoried merge routes are never-tier for the AI", () => {
  const tier = (p) => catalog.find((r) => r.method === "POST" && r.path === p)?.tier;
  assert.equal(tier("/api/mcp-admin/admin/switch-plan"), "never");
  // Owner 2026-12-22 opened the product merge by name: high, so each one waits for his own Approve in the ERP.
  for (const p of ["/api/scm/mfg-products/merge/plan", "/api/scm/mfg-products/merge/apply", "/api/scm/mfg-products/merge/models/plan", "/api/scm/mfg-products/merge/models/apply"]) assert.equal(tier(p), "high", p);
});

test("only a parent gate covering the whole mount is inherited; a path-scoped one is not reported as protection", async () => {
  const { coversMount } = await import("../scripts/lib/route-mount-cover.mjs");
  assert.equal(coversMount("*", "/"), true);
  assert.equal(coversMount("/*", "/merge"), true);
  assert.equal(coversMount("/merge/*", "/merge"), true);
  assert.equal(coversMount("/merge", "/merge/models"), true);
  assert.equal(coversMount("/admin/switch-plan", "/"), false);
  assert.equal(coversMount("/merge/plan", "/merge"), false);
  assert.equal(coversMount("/mergex", "/merge"), false);
});
