#!/usr/bin/env node
/* Read-only: the production facts the ON LOAN warehouse change depends on.
 *
 * Owner decision 2026-12-08: a Consignment Note moves goods into a hidden
 * per-company ON LOAN warehouse. Before writing the migration and the posting
 * code, four facts must come from production, not from DDL files:
 *   1. the columns scm.warehouses really has (code reads `is_consignment`,
 *      no migration in this repo creates it);
 *   2. the live labels of scm.warehouse_type;
 *   3. every warehouse per company: code, type, active flag, consignment flag;
 *   4. the source_doc_type constraint on scm.inventory_movements, and how many
 *      Consignment Notes per company hold stock movements today.
 *
 * Public log: warehouse codes, column names, enum labels and COUNTS only. No
 * document number, customer, amount or date.
 *
 * Writes nothing. SELECTs only. Exit 0 for every real answer.
 *
 * RE-RUN: safe and idempotent; SELECTs only. */
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { ssl: "require", prepare: false, max: 1 });
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);

try {
  const cols = await sql`
    SELECT column_name, data_type, udt_name
      FROM information_schema.columns
     WHERE table_schema = 'scm' AND table_name = 'warehouses'
     ORDER BY ordinal_position`;
  note(`warehouses columns (${cols.length}): ${cols.map((c) => `${c.column_name}:${c.udt_name}`).join(", ")}`);
  const hasConsign = cols.some((c) => c.column_name === "is_consignment");
  note(`is_consignment column present: ${hasConsign}`);

  const labels = await sql`
    SELECT e.enumlabel FROM pg_enum e
      JOIN pg_type t ON t.oid = e.enumtypid
      JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'scm' AND t.typname = 'warehouse_type'
     ORDER BY e.enumsortorder`;
  note(`warehouse_type labels: ${labels.map((l) => l.enumlabel).join(", ")}`);

  const whs = hasConsign
    ? await sql`SELECT c.code AS company, w.code, w.type::text AS type, w.is_active, w.is_consignment
                  FROM scm.warehouses w LEFT JOIN public.companies c ON c.id = w.company_id
                 ORDER BY c.code, w.code`
    : await sql`SELECT c.code AS company, w.code, w.type::text AS type, w.is_active, null::boolean AS is_consignment
                  FROM scm.warehouses w LEFT JOIN public.companies c ON c.id = w.company_id
                 ORDER BY c.code, w.code`;
  for (const w of whs) {
    note(`warehouse company=${w.company} code=${w.code} type=${w.type} active=${w.is_active} consignment=${w.is_consignment}`);
  }

  const cons = await sql`
    SELECT con.conname, pg_get_constraintdef(con.oid) AS def
      FROM pg_constraint con
      JOIN pg_class r ON r.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = r.relnamespace
     WHERE n.nspname = 'scm' AND r.relname = 'inventory_movements' AND con.contype = 'c'`;
  for (const c of cons) note(`movement check ${c.conname}: ${c.def}`);
  const sdt = await sql`
    SELECT data_type, udt_name FROM information_schema.columns
     WHERE table_schema = 'scm' AND table_name = 'inventory_movements' AND column_name = 'source_doc_type'`;
  note(`source_doc_type column: ${sdt.map((r) => `${r.data_type}/${r.udt_name}`).join(",")}`);

  const cn = await sql`
    SELECT c.code AS company, d.status::text AS status, count(*)::int AS notes
      FROM scm.consignment_delivery_orders d LEFT JOIN public.companies c ON c.id = d.company_id
     GROUP BY 1, 2 ORDER BY 1, 2`;
  for (const r of cn) note(`CN company=${r.company} status=${r.status} notes=${r.notes}`);

  const mv = await sql`
    SELECT c.code AS company, m.source_doc_type::text AS t, m.movement_type::text AS mt,
           count(*)::int AS rows, count(DISTINCT m.source_doc_id)::int AS docs
      FROM scm.inventory_movements m
      JOIN scm.consignment_delivery_orders d ON d.id::text = m.source_doc_id::text
      LEFT JOIN public.companies c ON c.id = d.company_id
     GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`;
  for (const r of mv) note(`CN movements company=${r.company} type=${r.t} ${r.mt} rows=${r.rows} notes=${r.docs}`);
} catch (e) {
  console.error(`read failed: ${e.message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
