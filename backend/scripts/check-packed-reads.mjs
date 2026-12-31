import postgres from "postgres";
import "../src/routes/assr.ts";
import { packedSql, unseal, unsealRows } from "../src/db/packed.ts";
import { d1Compat } from "../src/db/d1-compat.ts";
import { soCustomerRowsStatement } from "../src/scm/lib/so-customers-sql.ts";
import { soFunnelStatements } from "../src/scm/lib/so-funnel-values-sql.ts";
import { jsonRows } from "../src/scm/lib/list-sql.ts";
import { listAssrCases } from "../src/services/assr.ts";
import { listShareEvents } from "../src/services/shareCalendar.ts";
import { BOARD_DATA_SQL, BOARD_HEAD_SQL } from "../src/scm/lib/delivery-board-sql.ts";

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is not set"); process.exit(2); }
const sql = postgres(url, { max: 1, prepare: false, fetch_types: false, types: { bigint: { to: 20, from: [20], parse: Number, serialize: String } }, onnotice: () => undefined, connection: { default_transaction_read_only: "on" } });
const kb = (n) => `${Math.round(n / 1000)} kB`;
let differing = 0;

async function compare(tx, name, text, params) {
  let t = performance.now();
  const plain = JSON.stringify((await tx.unsafe(`SELECT coalesce(json_agg(q)::text, '[]') AS j FROM (${text}\n) q`, params))[0].j);
  const plainMs = performance.now() - t;
  t = performance.now();
  const sealed = (await tx.unsafe(packedSql(text), params))[0].packed;
  const packedMs = performance.now() - t;
  t = performance.now();
  const opened = unseal(Buffer.from(sealed, "base64"));
  const openMs = performance.now() - t;
  const same = JSON.stringify(opened) === plain;
  if (!same) differing += 1;
  console.log(`${name}: ${same ? "same" : "DIFFERENT"} | plain ${kb(Buffer.byteLength(opened))}, packed ${kb(sealed.length)} | read ${plainMs.toFixed(0)} ms, packed read ${packedMs.toFixed(0)} ms, open ${openMs.toFixed(0)} ms`);
  return JSON.parse(opened);
}

/** A whole read, off and on: `read(env, tx)` must give the same JSON, which is what the screen receives. */
async function compareRead(tx, name, read) {
  const answers = [];
  for (const DB_PACKED of ["off", "on"]) {
    let bytes = 0;
    const counted = { unsafe: async (text, params) => {
      const rows = await tx.unsafe(text, params);
      bytes += rows.reduce((n, row) => n + Object.values(row).reduce((m, v) => m + Buffer.byteLength(String(v ?? "")), 0), 0);
      return rows;
    } };
    const t = performance.now();
    const answer = await read({ DB: d1Compat(() => counted), DB_PACKED }, counted);
    answers.push({ json: JSON.stringify(answer), bytes, ms: performance.now() - t, rows: (answer.data ?? answer).length });
  }
  const [plain, packed] = answers;
  const same = plain.json === packed.json;
  if (!same) differing += 1;
  console.log(`${name}: ${same ? "same" : "DIFFERENT"} | ${plain.rows} rows | plain ${kb(plain.bytes)}, packed ${kb(packed.bytes)} | ${plain.ms.toFixed(0)} ms, packed ${packed.ms.toFixed(0)} ms`);
  if (!same) console.log(`  fields: ${differentFields(JSON.parse(plain.json), JSON.parse(packed.json)).join(", ")}`);
}

/** A PostgREST page: the aggregate it calls for a packed answer against the one it calls for a plain answer. */
async function compareRestPage(tx, table, limit) {
  const page = `SELECT * FROM scm.${table} ORDER BY 1 LIMIT ${limit}`;
  let t = performance.now();
  const [{ j }] = await tx.unsafe(`SELECT coalesce(json_agg(q), '[]')::text AS j FROM (${page}) q`);
  const plainMs = performance.now() - t;
  t = performance.now();
  const [{ sealed }] = await tx.unsafe(`SELECT scm.packed_rows(q)::bytea AS sealed FROM (${page}) q`);
  const packedMs = performance.now() - t;
  const same = JSON.stringify(JSON.parse(j)) === JSON.stringify(JSON.parse(unsealRows(sealed)));
  if (!same) differing += 1;
  console.log(`REST ${table}, ${limit} rows: ${same ? "same" : "DIFFERENT"} | plain ${kb(Buffer.byteLength(j))}, packed ${kb(sealed.length)} | ${plainMs.toFixed(0)} ms, packed ${packedMs.toFixed(0)} ms`);
}

/** Names of the fields that differ, never their values: the log of a public repo is public. */
function differentFields(a, b) {
  const [x, y] = [a.data ?? a, b.data ?? b];
  return [...new Set(x.flatMap((row, i) => Object.keys(row).filter((k) => JSON.stringify(row[k]) !== JSON.stringify(y[i]?.[k]))))];
}

try {
  const [ext] = await sql`SELECT n.nspname AS schema, e.extversion AS version FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pgcrypto'`;
  console.log(`pgcrypto: ${ext ? `${ext.version} in ${ext.schema}` : "NOT INSTALLED (packed reads would be served plain)"}`);
  if (ext) {
    await sql.begin("isolation level repeatable read read only", async (tx) => {
      const [head] = await compare(tx, "board head", BOARD_HEAD_SQL, [null, null, null, null, null, false, false]);
      const docs = JSON.stringify(head.so.map((r) => r[0]));
      const pairs = JSON.stringify(head.so.map((r) => [r[0], Number(r[1])]));
      await compare(tx, "board data", BOARD_DATA_SQL, [docs, true, "open", null, pairs, "[]", null]);
      await compare(tx, "board data, counts", BOARD_DATA_SQL, [docs, false, "open", null, pairs, "[]", null]);
      const all = (q) => q.gt("company_id", 0);
      const customers = soCustomerRowsStatement(all);
      const funnels = soFunnelStatements(["doc_no", "status", "debtor_name", "agent", "sales_location", "branding", "city", "currency"], all);
      for (const [name, st] of [["customer list", customers], ["filter values", funnels.view], ["filter values, AutoCount numbers", funnels.base]]) {
        await compareRead(tx, name, (env, db) => jsonRows(db, st.text, st.values, st.cols, env.DB_PACKED === "on"));
      }
      await compareRead(tx, "service cases", (env) => listAssrCases(env, { per_page: 200, include_archived: true }));
      const busiest = async (column) => (await tx.unsafe(`SELECT ${column} AS v FROM projects WHERE lower(status) = 'confirmed' AND archived_at IS NULL AND ${column} IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`))[0]?.v ?? "";
      for (const column of ["brand", "contractor"]) {
        const value = await busiest(column);
        await compareRead(tx, `${column} calendar`, (env) => listShareEvents(env, { column, value }));
      }
      const state = await busiest("state");
      await compareRead(tx, "region calendar", (env) => listShareEvents(env, { column: "state", values: [state] }));
      const [{ installed }] = await tx.unsafe("SELECT to_regproc('scm.packed_rows') IS NOT NULL AS installed");
      if (!installed) console.log("REST pages: scm.packed_rows is not installed here");
      for (const table of installed ? ["mfg_sales_orders_with_payment_totals", "mfg_sales_order_items", "delivery_orders", "delivery_order_items", "inventory_movements", "mfg_products"] : []) {
        for (const limit of [50, 1000]) await compareRestPage(tx, table, limit);
      }
      await compare(tx, "empty answer", "SELECT doc_no FROM scm.mfg_sales_orders WHERE false", []);
    });
    console.log(differing ? `${differing} read(s) DIFFER: do not switch packing on` : "every packed read equals its plain read");
  }
} finally {
  await sql.end();
}
