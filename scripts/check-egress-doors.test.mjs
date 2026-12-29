import assert from "node:assert/strict";
import { test } from "node:test";
import { countPlain, over } from "./check-egress-doors.mjs";

test("a plain list read, a raw client and a Drizzle client each count", () => {
  assert.equal(countPlain("const r = await env.DB.prepare(q).all<Row>();\nconst s = getSql(url);\nconst d = getDb(env);"), 3);
});

test("Promise.all, a packed read and a waived line do not count", () => {
  assert.equal(countPlain("await Promise.all([a, b]);\nawait packedAll(env, env.DB.prepare(q));"), 0);
  assert.equal(countPlain("// egress-ok: one row\nconst r = await q.all();\nconst t = q.all(); // egress-ok: two rows"), 0);
  assert.equal(countPlain("// egress-ok:\nconst r = await q.all();"), 1);
});

test("a file fails above its ceiling, and a new file has a ceiling of none", () => {
  assert.deepEqual(over({ "a.ts": 2, "b.ts": 1, "c.ts": 3 }, { "a.ts": 2, "c.ts": 2 }), [["b.ts", 1], ["c.ts", 3]]);
});
