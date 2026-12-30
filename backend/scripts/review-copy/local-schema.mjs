// Builds, on a LOCAL PostgreSQL, as much of the ERP's schema as this repository
// can give, for rehearsing the review copy's seed. It is not the live schema:
// the migration tree cannot build an empty database (pg-migrate.mjs skips the
// baseline and scm was first loaded from an export), so this is best effort.
// What it cannot build is returned, never hidden. Never used against a hosted
// database: the review copy's build loads production's schema instead.
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { splitSqlStatements } from "../lib/split-sql.mjs";
import { VOCABULARY } from "../lib/vocabulary.mjs";

// The names a file from before the renames was written with, and today's.
const renamed = (canonical) => VOCABULARY.find((entry) => entry.canonical === canonical).retired;
const [MONEY, ITEM] = ["_sen", "item_code"];
const [OLD_MONEY] = renamed(MONEY);
const OLD_ITEMS = renamed(ITEM);

const backend = (p) => new URL(`../../${p}`, import.meta.url);
const read = (p) => readFileSync(backend(p), "utf8");
const chunks = (p) => read(p).split("--> statement-breakpoint").flatMap((c) => splitSqlStatements(c));

const NOW = "to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')";

/** A SQLite default as PostgreSQL, for the plain shapes the snapshot holds. */
function pgDefault(dflt) {
  if (dflt === null || dflt === undefined) return "";
  if (/^datetime\(\s*'now'/i.test(dflt)) return ` DEFAULT ${NOW}`;
  if (/^(-?\d+(\.\d+)?|'[^']*'|NULL)$/i.test(dflt)) return ` DEFAULT ${dflt}`;
  return "";
}

const PG_TYPE = [[/INT/i, "integer"], [/REAL|FLOA|DOUB/i, "double precision"], [/BLOB/i, "bytea"]];

/** The public tables production got from D1, read off the committed test snapshot. */
function d1Tables() {
  const lite = new DatabaseSync(":memory:");
  lite.exec("PRAGMA foreign_keys = OFF");
  lite.exec(read("tests/generated/test-schema-snapshot.sql"));
  const names = lite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  return names.map(({ name }) => {
    const cols = lite.prepare(`PRAGMA table_info("${name}")`).all();
    const pk = cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk);
    const serial = pk.length === 1 && /INT/i.test(pk[0].type);
    const defs = cols.map((c) => {
      if (serial && c.name === pk[0].name) return `"${c.name}" serial`;
      const type = PG_TYPE.find(([re]) => re.test(c.type))?.[1] ?? "text";
      return `"${c.name}" ${type}${c.notnull ? " NOT NULL" : ""}${pgDefault(c.dflt_value)}`;
    });
    if (pk.length) defs.push(`PRIMARY KEY (${pk.map((c) => `"${c.name}"`).join(", ")})`);
    const uniques = lite.prepare(`PRAGMA index_list("${name}")`).all().filter((i) => i.unique && i.origin === "u");
    for (const u of uniques) {
      const on = lite.prepare(`PRAGMA index_info("${u.name}")`).all().map((i) => `"${i.name}"`);
      defs.push(`UNIQUE (${on.join(", ")})`);
    }
    const adds = cols.filter((c) => !c.pk).map((c) => {
      const type = PG_TYPE.find(([re]) => re.test(c.type))?.[1] ?? "text";
      return `ALTER TABLE public."${name}" ADD COLUMN IF NOT EXISTS "${c.name}" ${type}${pgDefault(c.dflt_value)}`;
    });
    return { name, adds, ddl: `CREATE TABLE IF NOT EXISTS public."${name}" (${defs.join(", ")})` };
  });
}

/* Columns the hosted database got by hand, which the routes name and no file here makes: the order
 * details a delivery order, invoice and return carry over, and a few stock columns. Without them the
 * list screens cannot be opened on this schema. The copy's build never uses any of this: it loads
 * production's structure. */
const SNAPSHOT = "agent email customer_type building_type branding venue ref customer_so_no sales_location customer_state customer_country note emergency_contact_name emergency_contact_phone emergency_contact_relationship";
const MONEY_SPLIT = "mattress_sofa bedframe accessories others";
const split = [...MONEY_SPLIT.split(" ").flatMap((c) => [`${c}${MONEY}`, `${c}_cost${MONEY}`])];
const totals = [`local_total${MONEY}`, `total_cost${MONEY}`, `total_margin${MONEY}`, "margin_pct_basis", "line_count"];
const address = "address1 address2 city state postcode phone";
const HAND_COLUMNS = {
  delivery_orders: `customer_delivery_date warehouse_id salesperson_id ${SNAPSHOT} venue_id po_doc_no ${split.join(" ")} service${MONEY} service_cost${MONEY} ${totals.join(" ")} currency`,
  sales_invoices: `${SNAPSHOT} ${address} venue_id po_doc_no salesperson_id customer_delivery_date confirmed_at ${split.join(" ")} service${MONEY} service_cost${MONEY} ${totals.join(" ")}`,
  delivery_returns: `${SNAPSHOT} ${address} venue_id do_doc_no salesperson_id warehouse_id ${split.join(" ")} ${totals.join(" ")} currency`,
  grns: "warehouse_id",
  mfg_sales_orders: "priority_rank priority_set_at priority_set_by priority_reason allocation_warehouse_id",
  // Text, as consignment/0178 gives its copy of the column and 20261007T1100 its copy of the reason.
  mfg_sales_order_payments: "online_type",
  inventory_movements: "reason_code",
  mfg_sales_order_items: "allocated_batch_no stock_qty_ready line_delivery_date line_delivery_date_overridden",
  delivery_order_items: `unit_cost${MONEY} line_cost${MONEY} line_margin${MONEY} line_delivery_date line_delivery_date_overridden`,
  delivery_return_items: `item_group description2 uom discount${MONEY} line_total${MONEY} unit_cost${MONEY} line_cost${MONEY} line_margin${MONEY} variants`,
  sales_invoice_items: `unit_cost${MONEY} line_cost${MONEY} line_margin${MONEY}`,
};
const columnType = (name) =>
  name === "warehouse_id" ? "uuid REFERENCES scm.warehouses (id)"
    : /(_id)$/.test(name) ? "uuid"
    : name === "variants" ? "jsonb"
    : name === "line_delivery_date_overridden" ? "boolean NOT NULL DEFAULT false"
    : /(_at)$/.test(name) ? "timestamptz"
    : /(_date)$/.test(name) ? "date"
    : name === "priority_rank" || name === "stock_qty_ready" || name === "line_count" || name === "margin_pct_basis" || name.endsWith(MONEY) ? "integer NOT NULL DEFAULT 0"
    : "text";

const HAND_MADE = [
  ...["from", "to"].map((side) => `ALTER TABLE scm.stock_transfers RENAME CONSTRAINT "stock_transfers_${side}_warehouse_id_warehouses_id_fk" TO "stock_transfers_${side}_warehouse_id_fkey"`),
  `CREATE TABLE IF NOT EXISTS scm.mrp_category_lead_times (
     category text PRIMARY KEY CHECK (category IN ('sofa','bedframe','mattress','accessory','service')),
     lead_days integer NOT NULL DEFAULT 0 CHECK (lead_days >= 0), updated_at timestamptz NOT NULL DEFAULT now())`,
  `ALTER TYPE scm.mfg_so_status ADD VALUE IF NOT EXISTS 'DRAFT' BEFORE 'CONFIRMED'`,
  `ALTER TYPE scm.sales_invoice_status ADD VALUE IF NOT EXISTS 'VOID'`,
  `ALTER TYPE scm.purchase_invoice_status ADD VALUE IF NOT EXISTS 'VOID'`,
  "ALTER TABLE public.project_checklist_attachments ADD COLUMN IF NOT EXISTS caption text",
  ...Object.entries(HAND_COLUMNS).flatMap(([table, names]) =>
    names.split(" ").map((name) => `ALTER TABLE scm.${table} ADD COLUMN IF NOT EXISTS ${name} ${columnType(name)}`)),
];

/* Also made by hand, but only once the tree has finished dropping and recreating what they sit on. */
const HAND_MADE_LAST = [
  "ALTER TABLE scm.grn_items ADD COLUMN IF NOT EXISTS rack_id uuid",
  "ALTER TABLE scm.supplier_material_bindings ADD COLUMN IF NOT EXISTS is_cost_anchor boolean NOT NULL DEFAULT false",
  // The two compatibility views 0136 records as made on the hosted database.
  "CREATE OR REPLACE VIEW public.lorries AS SELECT * FROM scm.lorries",
  "CREATE OR REPLACE VIEW public.trips AS SELECT t.*, NULL::integer AS project_id FROM scm.trips AS t",
];

const REBUILT_VIEWS = ["suppliers_with_derived_category"];

/** The public tables the files after the baseline create. */
const tablesMadeBy = (files) => new Set(files.flatMap((f) =>
  [...read(`src/db/migrations-pg/${f}`).matchAll(/^\s*CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?"?(\w+)"?\s*\(/gim)].map((m) => m[1])));

/** A statement written with names a later migration changed, in today's names. */
function todaysNames(stmt) {
  let out = stmt.replace(new RegExp(`${OLD_MONEY}\\b`, "g"), MONEY);
  for (const old of OLD_ITEMS) out = out.replace(new RegExp(`\\b${old}\\b`, "g"), ITEM);
  return out;
}

const notTx = (s) => !/^(?:\s|--[^\n]*\n)*(BEGIN|COMMIT)\s*;?\s*$/i.test(s);

/** `sql` is a postgres.js client (max 1) on an empty local database whose
 *  roles anon, authenticated and service_role exist. */
export async function buildLocalSchema(sql) {
  const failed = [];
  const attempt = async (label, stmt, path) => {
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL search_path = ${path}`);
        await tx.unsafe(stmt);
      });
      return true;
    } catch (e) {
      failed.push({ label, stmt, path, why: e.message });
      return false;
    }
  };
  const all = async (label, stmts, path) => { for (const s of stmts) await attempt(label, s, path); };

  await sql.unsafe("CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA extensions; CREATE SCHEMA IF NOT EXISTS scm");
  await all("0000_baseline", chunks("src/db/migrations-pg/0000_baseline.sql"), "public, extensions");
  const files = readdirSync(backend("src/db/migrations-pg")).filter((f) => f.endsWith(".sql") && f !== "0000_baseline.sql").sort();
  // A table a later Postgres migration makes is left to that file, which has its real column types.
  const inTree = tablesMadeBy(files);
  const tree = [];
  for (const t of d1Tables()) {
    const [there] = await sql`SELECT to_regclass(format('public.%I', ${t.name}::text)) AS r`;
    if (!there.r && inTree.has(t.name)) tree.push(t);
    else if (!there.r) await attempt("d1-snapshot", t.ddl, "public, extensions");
    else await all("d1-snapshot", t.adds, "public, extensions");
  }
  // The export was later swept to today's money suffix. The tree renames it itself (0305), so the
  // pre-tree files are loaded with the names they had then.
  const before0305 = (stmts) => stmts.map((s) => s.replace(new RegExp(`${MONEY}\\b`, "g"), OLD_MONEY));
  await all("2990s-full-schema", before0305(chunks("scripts/scm-schema/2990s-full-schema.sql").map((s) => s.replaceAll('"public".', '"scm".'))), "scm, public, extensions");
  for (const f of ["consignment/0153_consignment_module.sql", "consignment/0154_purchase_consignment_module.sql", "consignment/0178_consignment_so_payment_online_type.sql", "port-missing-functions-triggers.sql", "inventory-fifo-trigger.sql", "0103-0110-si-payments-and-credits.sql", "customer-credit-atomic-apply.sql"]) {
    await all(f, before0305(splitSqlStatements(read(`scripts/scm-schema/${f}`)).filter(notTx)), "scm, public, extensions");
  }

  // Made on the hosted database by hand before the tree used them (scripts/scm-schema/fix-scm-endpoint-drift.mjs
  // and status values no file adds).
  for (const stmt of HAND_MADE) await attempt("hand-made", stmt, "scm, public, extensions");

  const runFile = async (f) => {
    const stmts = splitSqlStatements(read(`src/db/migrations-pg/${f}`)).filter(notTx);
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe("SET LOCAL search_path = public, extensions");
        for (const s of stmts) await tx.unsafe(s);
      });
      return [];
    } catch {
      // Statement by statement, so one missing object does not lose the file.
      const lost = [];
      let path = "public, extensions";
      for (const s of stmts) {
        const set = /^(?:\s|--[^\n]*\n)*SET\s+(?:LOCAL\s+)?search_path\s*(?:=|TO)\s*([^;]+)/i.exec(s);
        if (set) { path = `${set[1].trim()}, extensions`; continue; }
        try {
          await sql.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL search_path = ${path}`);
            await tx.unsafe(s);
          });
        } catch (e) { lost.push({ label: f, stmt: s, path, why: e.message }); }
      }
      return lost;
    }
  };
  let lostByFile = new Map();
  for (const f of files) lostByFile.set(f, await runFile(f));
  // Where the replay stopped short of a rename, finish it.
  const stale = await sql`
    SELECT c.table_name AS t, c.column_name AS old
      FROM information_schema.columns c JOIN information_schema.tables b
        ON b.table_schema = c.table_schema AND b.table_name = c.table_name AND b.table_type = 'BASE TABLE'
     WHERE c.table_schema = 'scm'`;
  for (const { t, old } of stale) {
    const now = OLD_ITEMS.includes(old) ? ITEM : old.endsWith(OLD_MONEY) ? old.slice(0, -OLD_MONEY.length) + MONEY : null;
    if (!now) continue;
    try { await sql.unsafe(`ALTER TABLE scm."${t}" RENAME COLUMN "${old}" TO "${now}"`); } catch { /* both names exist */ }
  }

  // Retry what failed, for objects a later file or the renames created, until nothing more goes in.
  // A statement refused for a name that has since changed is tried again in today's names, and one
  // written for the other schema with both on the path.
  let left = [...lostByFile.values()].flat();
  for (let progressed = true; progressed; ) {
    progressed = false;
    const still = [];
    for (const x of left) {
      let why = x.why;
      let done = false;
      for (const [stmt, path] of [[x.stmt, x.path], [todaysNames(x.stmt), x.path], [todaysNames(x.stmt), "scm, public, extensions"]]) {
        try {
          await sql.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL search_path = ${path}`);
            await tx.unsafe(stmt);
          });
          done = true;
          break;
        } catch (e) { why = e.message; }
      }
      if (done) progressed = true;
      else still.push({ ...x, why });
    }
    left = still;
  }

  // What the snapshot knows of those tables and no migration added.
  for (const t of tree) await all("d1-snapshot", t.adds, "public, extensions");

  for (const stmt of HAND_MADE_LAST) await attempt("hand-made-last", stmt, "public, extensions");

  // A view redefined several times can be left at an early version by the order of the retries: build
  // the tree's last word on it.
  for (const view of REBUILT_VIEWS) {
    const wanted = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?VIEW\\s+scm\\.${view}\\b`, "i");
    const last = files.flatMap((f) => splitSqlStatements(read(`src/db/migrations-pg/${f}`))).filter((t) => wanted.test(t)).at(-1);
    await attempt("last-view", `DROP VIEW IF EXISTS scm.${view}`, "scm, public, extensions");
    await attempt("last-view", todaysNames(last), "public, extensions");
  }
  failed.push(...left);
  // Made out of band on the hosted database; the staff-account triggers draw from them.
  await sql.unsafe("CREATE SEQUENCE IF NOT EXISTS scm.driver_code_seq; CREATE SEQUENCE IF NOT EXISTS scm.helper_code_seq");

  // One more thing the hosted database has that no file here makes: ids that number themselves.
  const bare = await sql`
    SELECT format('%I.%I', n.nspname, c.relname) AS t FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid AND c.relkind = 'r' JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('public', 'scm') AND a.attname = 'id' AND a.attnotnull AND a.attidentity = ''
       AND a.atttypid IN ('int4'::regtype, 'int8'::regtype) AND NOT a.atthasdef`;
  for (const { t } of bare) await sql.unsafe(`ALTER TABLE ${t} ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY`);

  // The copy is built from a schema-only dump, so it starts with no rows: neither does this.
  const tables = await sql`SELECT quote_ident(schemaname) || '.' || quote_ident(tablename) AS t FROM pg_tables WHERE schemaname IN ('public', 'scm')`;
  await sql.begin(async (tx) => {
    await tx.unsafe("SET LOCAL session_replication_role = replica"); // truncate guards are for hosted data
    await tx.unsafe(`TRUNCATE ${tables.map((r) => r.t).join(", ")} RESTART IDENTITY CASCADE`);
  });
  return { failed };
}
