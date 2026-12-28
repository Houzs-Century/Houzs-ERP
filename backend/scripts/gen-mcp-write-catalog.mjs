#!/usr/bin/env node
// The AI Connector's write-route catalog (owner 2026-12-13): every POST / PUT / PATCH / DELETE route with
// its module, permission gates, body keys, before-reader, audit and tier. Reads the mounted route list
// from generate-route-capability-matrix.mjs, applies scripts/mcp-write-overrides.json.
//   node scripts/gen-mcp-write-catalog.mjs           write src/services/mcp-write-catalog.json
//   node scripts/gen-mcp-write-catalog.mjs --check   fail when a write route is missing, extra, or described differently
//   node scripts/gen-mcp-write-catalog.mjs --rows    print every row (method, path, file:line, ...) as JSON
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildCatalog, catalogDrift } from "./lib/mcp-write-catalog-build.mjs";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outPath = path.join(backendRoot, "src", "services", "mcp-write-catalog.json");

const loc = spawnSync(process.execPath, [path.join(backendRoot, "scripts", "generate-route-capability-matrix.mjs"), "--locations"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
if (loc.status !== 0) {
  console.error(loc.stderr);
  process.exit(1);
}
const { catalog, rows } = buildCatalog(backendRoot, loc.stdout);

if (process.argv.includes("--rows")) {
  process.stdout.write(JSON.stringify(rows));
} else if (process.argv.includes("--check")) {
  const committed = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, "utf8")) : { routes: [] };
  const d = catalogDrift(committed, catalog);
  if (d.missing.length || d.extra.length || d.changed.length) {
    console.error("The AI Connector write catalog is stale. Run: node backend/scripts/gen-mcp-write-catalog.mjs");
    for (const m of d.missing) console.error(`  missing: ${m}`);
    for (const m of d.extra) console.error(`  no longer a route: ${m}`);
    for (const m of d.changed) console.error(`  changed: ${m}`);
    process.exit(1);
  }
  console.log(`AI Connector write catalog is current (${catalog.routes.length} write routes).`);
} else {
  fs.writeFileSync(outPath, `{"generatedBy":${JSON.stringify(catalog.generatedBy)},"routes":[\n${catalog.routes.map((r) => JSON.stringify(r)).join(",\n")}\n]}\n`);
  const by = (t) => catalog.routes.filter((r) => r.tier === t).length;
  console.log(`Wrote ${catalog.routes.length} write routes (normal ${by("normal")}, high ${by("high")}, never ${by("never")}) to ${path.relative(backendRoot, outPath)}`);
}
