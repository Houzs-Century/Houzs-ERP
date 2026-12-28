import postgres from "postgres";
import "../src/routes/assr.ts";
import { packedSql, unseal } from "../src/db/packed.ts";
import { BOARD_DATA_SQL, BOARD_HEAD_SQL } from "../src/scm/lib/delivery-board-sql.ts";

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is not set"); process.exit(2); }
const sql = postgres(url, { max: 1, prepare: false, onnotice: () => undefined, connection: { default_transaction_read_only: "on" } });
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
      await compare(tx, "empty answer", "SELECT doc_no FROM scm.mfg_sales_orders WHERE false", []);
    });
    console.log(differing ? `${differing} read(s) DIFFER: do not switch packing on` : "every packed read equals its plain read");
  }
} finally {
  await sql.end();
}
if (differing) process.exit(1);
