import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scanCode, scanMigration, selfTest } from "./check-no-courier-writes.mjs";

test("every built-in probe gives its expected verdict", () => {
  assert.deepEqual(selfTest(), []);
});

test("a supabase update payload spread over lines is refused, with its line", () => {
  const text = ["const a = 1;", "await sb", "  .from('delivery_orders')", "  .update({", "    status: 'DRAFT',", "    courier_tracking_no: no,", "  })"].join("\n");
  assert.deepEqual(scanCode(text).map((f) => f.line), [4]);
});

test("an upsert with a quoted courier key is refused", () => {
  assert.equal(scanCode(`sb.from('delivery_orders').upsert({ "courier_status": s })`).length, 1);
});

test("reading and filtering on a courier column is allowed", () => {
  const text = "const rows = await sql`SELECT id FROM scm.delivery_orders WHERE courier_status IS NOT NULL`;\nreturn rows.map((r) => ({ courierStatus: r.courier_status }));";
  assert.deepEqual(scanCode(text), []);
});

test("a migration dropping a courier column is refused", () => {
  assert.equal(scanMigration("ALTER TABLE scm.delivery_orders DROP COLUMN courier_status;").length, 1);
});

test("the repository today has no courier write", () => {
  const script = fileURLToPath(new URL("./check-no-courier-writes.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
