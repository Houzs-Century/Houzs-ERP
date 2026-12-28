#!/usr/bin/env node
/**
 * Houzs-TMS decision D2: the TMS owns, migrates and writes the `courier_*`
 * columns of scm.delivery_orders; the ERP may read them, never write or migrate them.
 * Escape for a migration that only reads one (a view): `-- courier-read-ok: <reason>` on that line.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = "backend/src/db/migrations-pg";
const CODE_DIRS = ["backend/src", "backend/scripts"];
const CODE_EXT = /\.(ts|tsx|mts|js|mjs|cjs)$/;
const TEST_FILE = /\.test\.|[\\/]tests?[\\/]|[\\/]__tests__[\\/]/;
const COURIER = /\bcourier_[a-z0-9_]+/i;
const COURIER_KEY = /\bcourier_[a-z0-9_]+["']?\s*:|\bcourier[A-Z]\w*\s*:/;
const CAPABILITY_KEY = /'scm\.do\.courier_(?:view|manage)'/g;
const READ_OK = /--[ \t]*courier-read-ok:[ \t]*\S/;

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

function balancedArgs(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

/** Every courier_* write in one source file: [{ line, why }]. */
export function scanCode(text) {
  const findings = [];
  for (const m of text.matchAll(/\.(set|values|update|insert|upsert)\s*\(/g)) {
    const args = balancedArgs(text, m.index + m[0].length - 1);
    if (COURIER_KEY.test(args)) findings.push({ line: lineOf(text, m.index), why: `.${m[1]}() writes a courier column` });
  }
  const sqlShapes = [
    [/\bUPDATE\s+[\w."]+\s+SET\b([\s\S]*?)(?:\bWHERE\b|\bRETURNING\b|\bFROM\b|;|`|$)/gi, "UPDATE ... SET a courier column"],
    [/\bINSERT\s+INTO\s+[\w."]+\s*\(([^)]*)\)/gi, "INSERT INTO a courier column"],
    [/\bALTER\s+TABLE\b([^;`]*)/gi, "ALTER TABLE on a courier column"],
  ];
  for (const [re, why] of sqlShapes) {
    for (const m of text.matchAll(re)) if (COURIER.test(m[1])) findings.push({ line: lineOf(text, m.index), why });
  }
  return findings;
}

/** Every line of a migration that names a courier_* column outside a comment; the two D10 permission keys are not columns. */
export function scanMigration(text) {
  return text.split("\n").flatMap((raw, i) => {
    const code = raw.replace(/--.*$/, "").replace(CAPABILITY_KEY, "''");
    if (!COURIER.test(code) || READ_OK.test(raw)) return [];
    return [{ line: i + 1, why: "a migration names a courier column (the TMS migrates these)" }];
  });
}

const PROBES = [
  ["code", "await sb.from('delivery_orders').update({ courier_status: 'X' }).eq('id', 1);", 1],
  ["code", "db.update(deliveryOrders).set({ courierTrackingNo: no })", 1],
  ["code", "await sql`UPDATE scm.delivery_orders SET courier_status = ${s} WHERE id = ${id}`", 1],
  ["code", "await sql`INSERT INTO scm.delivery_orders (id, courier_order_id) VALUES (1, 2)`", 1],
  ["code", "await sql`SELECT courier_status FROM scm.delivery_orders WHERE courier_status = 'X'`", 0],
  ["code", "await sql`UPDATE scm.delivery_orders SET status = 'IN_TRANSIT' WHERE courier_status = 'PICKED'`", 0],
  ["code", "const { data } = await sb.from('delivery_orders').select('id, courier_tracking_no');", 0],
  ["code", "db.update(deliveryOrders).set({ status: 'DELIVERED' })", 0],
  ["migration", "ALTER TABLE scm.delivery_orders ADD COLUMN courier_status text;", 1],
  ["migration", "-- the TMS owns courier_status\nALTER TABLE scm.delivery_orders ADD COLUMN delivery_type text;", 0],
  ["migration", "CREATE VIEW v AS SELECT courier_status FROM scm.delivery_orders; -- courier-read-ok: report view", 0],
  ["migration", "CREATE VIEW v AS SELECT courier_status FROM scm.delivery_orders; -- courier-read-ok:", 1],
  ["migration", "SELECT p.id, 'scm.do.courier_manage' FROM public.positions p", 0],
  ["migration", "UPDATE scm.delivery_orders SET courier_status = 'scm.do.courier_view';", 1],
  ["migration", "ALTER TABLE scm.delivery_orders ADD COLUMN courier_manage text;", 1],
];

/** Probes that give the wrong verdict; empty when the matchers work. */
export function selfTest() {
  return PROBES.filter(([kind, text, want]) => (kind === "code" ? scanCode(text) : scanMigration(text)).length !== want)
    .map(([kind, text]) => `${kind}: ${text}`);
}

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name.startsWith(".")) return [];
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : [full];
  });
}

function main() {
  const broken = selfTest();
  if (broken.length) {
    console.error(`check-no-courier-writes: matcher self-test failed:\n${broken.join("\n")}`);
    process.exit(1);
  }
  const rel = (f) => path.relative(ROOT, f).replaceAll("\\", "/");
  const migrations = walk(path.join(ROOT, MIGRATIONS)).filter((f) => f.endsWith(".sql"));
  const code = CODE_DIRS.flatMap((d) => walk(path.join(ROOT, d))).filter((f) => CODE_EXT.test(f) && !TEST_FILE.test(rel(f)));
  if (migrations.length === 0 || code.length === 0) {
    console.error(`check-no-courier-writes: scanned ${migrations.length} migrations and ${code.length} code files; a scan of nothing is not a pass.`);
    process.exit(1);
  }
  const findings = [
    ...migrations.flatMap((f) => scanMigration(fs.readFileSync(f, "utf8")).map((x) => ({ file: rel(f), ...x }))),
    ...code.flatMap((f) => scanCode(fs.readFileSync(f, "utf8")).map((x) => ({ file: rel(f), ...x }))),
  ];
  if (findings.length) {
    console.error("The TMS owns the courier_* columns (Houzs-TMS D2). The ERP may read them, never write or migrate them:");
    for (const f of findings) console.error(`  ${f.file}:${f.line}  ${f.why}`);
    process.exit(1);
  }
  console.log(`check-no-courier-writes OK: ${migrations.length} migrations and ${code.length} code files, no courier_* write.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
