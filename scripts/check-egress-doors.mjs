#!/usr/bin/env node
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = new URL("../backend/src/", import.meta.url);
const CEILINGS = new URL("./egress-doors.json", import.meta.url);
const PLAIN_DOOR = /(?<!Promise)\.all\s*[<(]|\b(?:getDb|getSql|createClient)\(/g;
const WAIVED = /\begress-ok: \S/;

/** How many calls in a file read the database without packing and carry no `egress-ok: <why>`. */
export function countPlain(text) {
  const lines = text.split("\n");
  return lines.reduce((n, line, i) =>
    WAIVED.test(line) || WAIVED.test(lines[i - 1] ?? "") ? n : n + (line.match(PLAIN_DOOR) ?? []).length, 0);
}

/** Files above their ceiling. A file with no ceiling may have none. */
export function over(counts, ceilings) {
  return Object.entries(counts).filter(([file, n]) => n > (ceilings[file] ?? 0));
}

function main() {
  const counts = {};
  for (const entry of readdirSync(ROOT, { recursive: true }).map((e) => String(e).replaceAll("\\", "/")).sort()) {
    if (!entry.endsWith(".ts") || entry.endsWith(".test.ts")) continue;
    const n = countPlain(readFileSync(new URL(entry, ROOT), "utf8"));
    if (n) counts[entry] = n;
  }
  const bad = process.argv.includes("--init") ? [] : over(counts, JSON.parse(readFileSync(CEILINGS, "utf8")));
  for (const [file, n] of bad) {
    console.error(`${file}: ${n} plain database reads, more than its ceiling in scripts/egress-doors.json. ` +
      "A list read: packedAll(env, env.DB.prepare(...).bind(...)) or getSupabaseService(env). " +
      "A write, or a read of a few rows: add `// egress-ok: <why>` on the line above.");
  }
  if (!bad.length && /--(init|update)/.test(process.argv.join(" "))) writeFileSync(CEILINGS, `${JSON.stringify(counts, null, 2)}\n`);
  if (!bad.length) console.log(`egress doors: ${Object.keys(counts).length} files, none above its ceiling`);
  process.exit(bad.length ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
