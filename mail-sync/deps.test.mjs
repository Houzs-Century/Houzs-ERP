import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const lock = JSON.parse(readFileSync(new URL("./package-lock.json", import.meta.url), "utf8"));

const atLeast = (version, floor) => {
  const a = version.split(".").map(Number);
  const b = floor.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};

const FLOORS = { mailparser: "3.15.5", nodemailer: "10.1.4", "linkify-it": "5.0.2", "deepmerge-ts": "8.0.0" };

test("security audit ERP-30: the mail parser chain is past the DoS advisories", () => {
  for (const [name, floor] of Object.entries(FLOORS)) {
    const entries = Object.entries(lock.packages).filter(([path]) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`));
    assert.ok(entries.length > 0, `${name} is in the lockfile`);
    for (const [path, entry] of entries) assert.ok(atLeast(entry.version, floor), `${path} ${entry.version} < ${floor}`);
  }
});
