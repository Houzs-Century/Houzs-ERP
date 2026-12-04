// explain-three-stock-cases.mjs — READ-ONLY (2026-12-04).
//
// Reconstructs, for three SO lines that read NOT READY although their own PO
// was received, the full movement history of the exact (warehouse, item,
// variant) bucket and of the blank-variant bucket of the same item and
// warehouse: every movement with its lot consumptions, every lot with what
// consumed it, running balances in both ledgers, and the SO / PO / GRN / DO
// lines of the same item and variant. Company 1 only.
//
// Document numbers, item codes, variants, quantities and dates only (public
// log): line rows are printed through a column whitelist that drops names,
// remarks and money. One READ ONLY transaction; exits 0 for every answer.
import "./lib/public-log-guard.mjs";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) { console.error("REFUSED: DATABASE_URL not set."); process.exit(2); }
const sql = postgres(url, { ssl: "require", prepare: false, max: 1 });

const CASES = [
  { tag: "1", item: "JAGER-(Q)", itemLike: "%JAGER%", hint: "pc151-01", wh: "KL", so: "HC-SO-2610-175", po: "HC-PO-2611-091",
    docs: ["HC-DO-2610-401", "HC-DO-2610-396", "HC-SO-012996", "HC-SO-2609-199", "HC-GRN-2610-155", "HC-GRN-2610-064"] },
  { tag: "2", item: "SQUARE PILLOW", itemLike: "%SQUARE%PILLOW%", hint: "ch141-05", wh: "KL", so: "HC-SO-010070", po: "HC-PO-2610-319",
    docs: ["HC-DO-2610-231", "HC-SO-010214", "HC-GR-004091"] },
  { tag: "3", item: "SQUARE PILLOW", itemLike: "%SQUARE%PILLOW%", hint: "ch141-01", wh: "KL", so: "HC-SO-011561", po: "HC-PO-2610-249",
    docs: ["HC-DO-2609-201", "HC-SO-013278", "HC-GR-005356"] },
];

const DROP = /name|customer|phone|address|addr|email|contact|remark|note|cost|price|amount|total|sen|disc|tax|_rm$|payment|deposit|balance_due|signature|photo|image|url|json|created_by|updated_by|performed_by|user|staff|agent|sales_?person/i;
const fmt = (v) => v instanceof Date ? v.toISOString().slice(0, 16).replace("T", " ") : (v === null || v === undefined ? "-" : String(v));
const show = (row, keep = null) => Object.entries(row)
  .filter(([k, v]) => !DROP.test(k) && (!keep || keep.test(k)) && v !== null && v !== "" && (typeof v !== "object" || v instanceof Date))
  .map(([k, v]) => `${k}=${fmt(v)}`).join(" ");
const HEAD = /number|_no$|status|date|created_at|posted|migrated|so_item_id|source/i;
const sign = (m) => {
  const t = String(m.movement_type).toUpperCase();
  const q = Number(m.qty);
  if (t === "IN" || t.endsWith("_IN")) return Math.abs(q);
  if (t === "OUT" || t.endsWith("_OUT")) return -Math.abs(q);
  return q;
};

async function cols(tx, table) {
  const r = await tx`SELECT column_name FROM information_schema.columns WHERE table_schema = 'scm' AND table_name = ${table} ORDER BY ordinal_position`;
  return r.map((x) => x.column_name);
}

async function lines(tx, table, itemCode, hint, header) {
  const c = await cols(tx, table);
  if (!c.includes("item_code")) { console.log(`  (${table}: no item_code column)`); return []; }
  const rows = await tx.unsafe(`SELECT * FROM scm.${table} WHERE item_code = $1${c.includes("company_id") ? " AND company_id = 1" : ""}`, [itemCode]);
  const textCols = c.filter((k) => !DROP.test(k) || /variant/i.test(k));
  const hit = rows.filter((r) => textCols.some((k) => typeof r[k] === "string" && r[k].toLowerCase().includes(hint.toLowerCase()))
    || textCols.some((k) => r[k] && typeof r[k] === "object" && JSON.stringify(r[k]).toLowerCase().includes(hint.toLowerCase())));
  return { rows, hit, c, header };
}


// Who owns a movement: a DO OUT -> its SO line (+ that line's own PO/GRN);
// a GRN IN -> the PO line(s) of that batch for this item -> the SO line it was bought for.
async function soLineInfo(tx, id, itemCode) {
  {
    if (!id) return "no SO link";
    const [s] = await tx`SELECT doc_no, line_no, qty::float8 AS qty, stock_status, stock_qty_ready::float8 AS ready, allocated_batch_no, cancelled FROM scm.mfg_sales_order_items WHERE id = ${id}`;
    if (!s) return "SO line missing";
    const own = await tx`
      SELECT po.po_number, pi.qty::float8 AS q, pi.received_qty::float8 AS rq,
             (SELECT string_agg(g.grn_number || CASE WHEN coalesce(g.migrated_no_stock,false) THEN '*' ELSE '' END, ',') FROM scm.grn_items gi JOIN scm.grns g ON g.id = gi.grn_id WHERE gi.purchase_order_item_id = pi.id) AS grns
        FROM scm.purchase_order_items pi JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id
       WHERE pi.so_item_id = ${id} AND pi.item_code = ${itemCode}`;
    const dos = await tx`
      SELECT d.do_number, di.qty::float8 AS q, d.status::text AS st FROM scm.delivery_order_items di JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
       WHERE di.so_item_id = ${id}`;
    return `${s.doc_no} L${s.line_no} qty ${s.qty}${s.cancelled ? " CANCELLED" : ""} ${s.stock_status}/${s.ready ?? "-"}/${s.allocated_batch_no ?? "-"}; own PO ${own.map((o) => `${o.po_number} q${o.q} rcv${o.rq} -> ${o.grns ?? "no GRN"}`).join(" ; ") || "none"}; DOs ${dos.map((d) => `${d.do_number} x${d.q} ${d.st}`).join(" ; ") || "none"}`;
  }
}
async function owner(tx, m, itemCode) {
  const soLine = (id) => soLineInfo(tx, id, itemCode);
  if (m.source_doc_type === "DO") {
    const ls = await tx`SELECT di.so_item_id, di.qty::float8 AS q, di.committed_po_batch_no AS cb, di.committed_variant_key AS cvk, di.shipped_from, coalesce(di.ac_substituted,false) AS sub
                          FROM scm.delivery_order_items di WHERE di.delivery_order_id = ${m.source_doc_id} AND di.item_code = ${itemCode}`;
    const out = [];
    for (const l of ls) out.push(`DO line x${l.q} committed batch ${l.cb ?? "-"} committed vk ${l.cvk ? JSON.stringify(l.cvk) : "-"} shipped_from ${l.shipped_from ?? "-"}${l.sub ? " AC-SUBSTITUTED" : ""} => ${await soLine(l.so_item_id)}`);
    return out.join(" || ") || "DO has no line for item";
  }
  if (m.source_doc_type === "GRN" && m.batch_no) {
    const ps = await tx`SELECT pi.so_item_id, pi.qty::float8 AS q FROM scm.purchase_order_items pi JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id
                         WHERE po.po_number = ${m.batch_no} AND po.company_id = 1 AND pi.item_code = ${itemCode}`;
    const out = [];
    for (const p of ps) out.push(`bought for => ${await soLine(p.so_item_id)}`);
    return out.join(" || ") || "PO has no line for item";
  }
  return "";
}

async function runCase(tx, cs) {
  console.log(`\n\n################ CASE ${cs.tag}: ${cs.so} / ${cs.item} / hint "${cs.hint}" / ${cs.wh} / own PO ${cs.po}`);
  const whs = await tx`
    SELECT DISTINCT l.warehouse_id AS id, w.code, l.item_code, coalesce(l.variant_key,'') AS vk, l.qty_received::float8 AS q, l.qty_remaining::float8 AS rem, l.received_at
      FROM scm.inventory_lots l LEFT JOIN scm.warehouses w ON w.id = l.warehouse_id
     WHERE l.company_id = 1 AND l.batch_no = ${cs.po}`;
  console.log(`  lots with batch ${cs.po}: ${whs.map((x) => `${x.code ?? x.id} ${x.item_code} ${JSON.stringify(x.vk)} recv ${x.q} rem ${x.rem} @${fmt(x.received_at)}`).join(" | ") || "none"}`);
  const w = whs.find((x) => x.item_code.toUpperCase().includes(cs.item.split(" ")[0].replace("-(Q)", "").toUpperCase())) ?? whs[0];
  if (!w) { console.log("  warehouse not found"); return; }
  w.code = w.code ?? String(w.id);
  const items = await tx`
    SELECT item_code, count(*)::int AS n FROM scm.inventory_movements
     WHERE company_id = 1 AND warehouse_id = ${w.id} AND item_code ILIKE ${cs.itemLike} GROUP BY item_code ORDER BY item_code`;
  console.log(`  item codes like ${cs.itemLike} in ${cs.wh}: ${items.map((i) => `${i.item_code}(${i.n})`).join(", ")}`);
  const itemCode = items.find((i) => i.item_code === cs.item)?.item_code ?? items[0]?.item_code;
  if (!itemCode) return;
  const docs = [cs.po, ...cs.docs];
  const tgt = await tx`SELECT id FROM scm.mfg_sales_order_items WHERE company_id = 1 AND doc_no = ${cs.so} AND item_code = ${itemCode}`;
  for (const t of tgt) console.log(`  TARGET: ${await soLineInfo(tx, t.id, itemCode)}`);

  const vks = await tx`
    SELECT coalesce(variant_key, '') AS vk, count(*)::int AS n
      FROM scm.inventory_movements
     WHERE company_id = 1 AND warehouse_id = ${w.id} AND item_code = ${itemCode}
       AND (coalesce(variant_key, '') = '' OR variant_key ILIKE ${"%" + cs.hint + "%"}
            OR source_doc_no = ANY(${docs}::text[]) OR batch_no = ANY(${docs}::text[]))
     GROUP BY 1 ORDER BY 1`;
  console.log(`  variant keys in scope: ${vks.map((v) => JSON.stringify(v.vk) + ` (${v.n} mvts)`).join(" | ")}`);
  const named = await tx`
    SELECT m.created_at, m.movement_type::text AS t, m.source_doc_type, m.source_doc_no, m.qty::float8 AS qty, m.batch_no, coalesce(m.variant_key,'') AS vk, w2.code AS wh
      FROM scm.inventory_movements m LEFT JOIN scm.warehouses w2 ON w2.id = m.warehouse_id
     WHERE m.company_id = 1 AND m.item_code = ${itemCode} AND (m.source_doc_no = ANY(${docs}::text[]) OR m.batch_no = ANY(${docs}::text[]))
     ORDER BY m.created_at`;
  console.log(`  movements of ${itemCode} (any warehouse) on the named docs / batches:`);
  for (const m of named) console.log(`   ${fmt(m.created_at)} ${m.wh} ${m.t} ${m.source_doc_type} ${m.source_doc_no} qty ${m.qty} batch ${m.batch_no ?? "-"} vk ${JSON.stringify(m.vk)}`);
  const allVk = await tx`SELECT count(DISTINCT coalesce(variant_key,''))::int AS n FROM scm.inventory_movements WHERE company_id = 1 AND warehouse_id = ${w.id} AND item_code = ${itemCode}`;
  console.log(`  (item has ${allVk[0].n} distinct variant keys in ${cs.wh})`);

  for (const v of vks) {
    console.log(`\n  ======== BUCKET ${cs.wh} / ${itemCode} / ${v.vk ? JSON.stringify(v.vk) : "(blank)"}`);
    const [bal] = await tx`SELECT coalesce(sum(qty), 0)::float8 AS q FROM scm.inventory_balances
                            WHERE company_id = 1 AND warehouse_id = ${w.id} AND item_code = ${itemCode} AND coalesce(variant_key,'') = ${v.vk}`;
    const mv = await tx`
      SELECT m.* FROM scm.inventory_movements m
       WHERE m.company_id = 1 AND m.warehouse_id = ${w.id} AND m.item_code = ${itemCode} AND coalesce(m.variant_key,'') = ${v.vk}
       ORDER BY m.created_at, m.id`;
    const ids = mv.map((m) => m.id);
    const cons = ids.length ? await tx`
      SELECT c.*, l.source_doc_no AS lot_src, l.batch_no AS lot_batch, l.received_at AS lot_rcv, coalesce(l.variant_key,'') AS lot_vk
        FROM scm.inventory_lot_consumptions c JOIN scm.inventory_lots l ON l.id = c.lot_id
       WHERE c.movement_id::text = ANY(${ids.map(String)}::text[]) ORDER BY c.id` : [];
    let run = 0;
    console.log(`  QTY LEDGER (view inventory_balances = ${bal.q}); columns: date | type | doc | qty | signed | running | batch | consumed lots`);
    for (const m of mv) {
      run += sign(m);
      const cs2 = cons.filter((c) => String(c.movement_id) === String(m.id));
      const took = cs2.map((c) => `${Number(c.qty_consumed)} of lot[${c.lot_src ?? "-"} b=${c.lot_batch ?? "-"} rcv ${fmt(c.lot_rcv).slice(0, 10)}${c.lot_vk !== v.vk ? ` vk=${JSON.stringify(c.lot_vk)}` : ""}]${c.consumed_at ? ` @${fmt(c.consumed_at)}` : ""}`).join("; ");
      const taken = cs2.reduce((s, c) => s + Number(c.qty_consumed), 0);
      const isOut = sign(m) < 0;
      const own = v.vk && mv.length <= 40 ? await owner(tx, m, itemCode) : "";
      console.log(`  ${fmt(m.created_at)} | ${m.movement_type} | ${m.source_doc_type ?? "-"} ${m.source_doc_no ?? "-"} | ${m.qty} | ${sign(m)} | ${run} | ${m.batch_no ?? "-"} | ${took || (isOut ? "NONE" : "")}${isOut && taken < Math.abs(Number(m.qty)) ? `  [UNCOSTED ${Math.abs(Number(m.qty)) - taken}]` : ""}${m.reverses_movement_id ? " [reversal]" : ""}${own ? `
        OWNER: ${own}` : ""}`);
    }
    if (run !== Number(bal.q)) console.log(`  NOTE: running ${run} != view ${bal.q} (view sign convention differs)`);

    const lots = await tx`
      SELECT l.* FROM scm.inventory_lots l
       WHERE l.company_id = 1 AND l.warehouse_id = ${w.id} AND l.item_code = ${itemCode} AND coalesce(l.variant_key,'') = ${v.vk}
       ORDER BY l.received_at, l.id`;
    const lotIds = lots.map((l) => l.id);
    const lcons = lotIds.length ? await tx`
      SELECT c.*, m.source_doc_type AS m_type, m.source_doc_no AS m_doc, m.created_at AS m_at, coalesce(m.variant_key,'') AS m_vk, m.movement_type AS m_mt, m.batch_no AS m_batch
        FROM scm.inventory_lot_consumptions c LEFT JOIN scm.inventory_movements m ON m.id = c.movement_id
       WHERE c.lot_id::text = ANY(${lotIds.map(String)}::text[]) ORDER BY c.id` : [];
    console.log(`  LOT LEDGER (${lots.length} lots, open remaining ${lots.reduce((s, l) => s + Number(l.qty_remaining), 0)})`);
    const ev = [];
    for (const l of lots) {
      console.log(`   lot rcv ${fmt(l.received_at)} | ${l.source_doc_type ?? "-"} ${l.source_doc_no ?? "-"} | batch ${l.batch_no ?? "-"} | received ${l.qty_received} | remaining ${l.qty_remaining}`);
      ev.push({ at: l.received_at, d: Number(l.qty_received), what: `open ${l.source_doc_no ?? "-"} b=${l.batch_no ?? "-"}` });
      for (const c of lcons.filter((c) => String(c.lot_id) === String(l.id))) {
        const late = c.consumed_at && c.m_at && (new Date(c.consumed_at) - new Date(c.m_at)) > 60_000;
        console.log(`      -> ${Number(c.qty_consumed)} by ${c.m_mt ?? "?"} ${c.m_type ?? "-"} ${c.m_doc ?? c.source_doc_no ?? "-"} (mvt ${fmt(c.m_at)}${c.consumed_at ? `, consumed ${fmt(c.consumed_at)}` : ""}${late ? " RETRO" : ""}${c.m_vk !== v.vk ? ` mvt vk=${JSON.stringify(c.m_vk)}` : ""}${c.m_batch ? ` mvt batch ${c.m_batch}` : ""})`);
        ev.push({ at: c.consumed_at ?? c.m_at, d: -Number(c.qty_consumed), what: `consumed by ${c.m_doc ?? c.source_doc_no ?? "-"}` });
      }
    }
    ev.sort((a, b) => new Date(a.at) - new Date(b.at));
    let open = 0;
    console.log("  OPEN-LOT RUNNING (by event time):");
    for (const e of ev) { open += e.d; console.log(`   ${fmt(e.at)} ${e.d > 0 ? "+" : ""}${e.d} ${e.what} -> open ${open}`); }
  }

  // Consumptions of OUTs in this item+wh whose lot vk differs (cross-variant), just in case.
  const cross = await tx`
    SELECT m.source_doc_no, coalesce(m.variant_key,'') AS mvk, coalesce(l.variant_key,'') AS lvk, c.qty_consumed::float8 AS q
      FROM scm.inventory_lot_consumptions c JOIN scm.inventory_lots l ON l.id = c.lot_id JOIN scm.inventory_movements m ON m.id = c.movement_id
     WHERE l.company_id = 1 AND l.warehouse_id = ${w.id} AND l.item_code = ${itemCode}
       AND coalesce(m.variant_key,'') <> coalesce(l.variant_key,'')`;
  console.log(`\n  cross-variant consumptions for ${itemCode} @ ${cs.wh}: ${cross.length ? cross.map((x) => `${x.source_doc_no} ${JSON.stringify(x.mvk)}<-${JSON.stringify(x.lvk)} x${x.q}`).join("; ") : "none"}`);

  // Document lines of this item carrying the variant hint, plus every line of the named docs.
  for (const [table, docCol] of [["mfg_sales_order_items", "doc_no"], ["purchase_order_items", null], ["grn_items", null], ["delivery_order_items", null]]) {
    const r = await lines(tx, table, itemCode, cs.hint);
    if (!r.rows) continue;
    console.log(`\n  ${table}: ${r.rows.length} lines of ${itemCode}, ${r.hit.length} carry "${cs.hint}". columns: ${r.c.filter((k) => !DROP.test(k)).join(",")}`);
    // parent doc numbers
    if (r.hit.length > 12) { console.log(`    (${r.hit.length} lines; not listed)`); continue; }
    for (const row of r.hit) {
      let parent = "";
      const pt = { purchase_order_items: ["purchase_orders", "purchase_order_id"], grn_items: ["grns", "grn_id"], delivery_order_items: ["delivery_orders", "delivery_order_id"] }[table];
      if (pt && row[pt[1]]) { const [p] = await tx.unsafe(`SELECT * FROM scm.${pt[0]} WHERE id = $1`, [row[pt[1]]]); parent = p ? `[${show(p, HEAD)}]` : ""; }
      let soRef = "";
      if (row.so_item_id) { const [s] = await tx`SELECT doc_no, line_no FROM scm.mfg_sales_order_items WHERE id = ${row.so_item_id}`; soRef = s ? ` <SO ${s.doc_no} L${s.line_no}>` : ""; }
      console.log(`    ${parent}${soRef} :: ${show(row)} variants=${JSON.stringify(row.variants ?? null).slice(0, 300)}`);
    }
  }
}

try {
  await sql.begin("READ ONLY", async (tx) => {
    for (const t of ["inventory_movements", "inventory_lots", "inventory_lot_consumptions", "mfg_sales_order_items", "purchase_order_items", "grn_items", "delivery_order_items", "delivery_orders", "grns", "purchase_orders"]) {
      console.log(`COLUMNS ${t}: ${(await cols(tx, t)).join(",")}`);
    }
    const [vd] = await tx`SELECT pg_get_viewdef('scm.inventory_balances'::regclass, true) AS d`;
    console.log(`VIEW inventory_balances: ${vd.d.replace(/\s+/g, " ")}`);
    const types = await tx`SELECT movement_type::text AS t, coalesce(source_doc_type,'-') AS s, count(*)::int AS n, min(qty)::float8 AS mn, max(qty)::float8 AS mx FROM scm.inventory_movements WHERE company_id = 1 GROUP BY 1,2 ORDER BY 1,2`;
    console.log(`MOVEMENT TYPES: ${types.map((x) => `${x.t}/${x.s} n=${x.n} [${x.mn}..${x.mx}]`).join("; ")}`);
    const dchk = await tx`SELECT do_number, status::text AS st, coalesce(is_dropship,false) AS ds, company_id, warehouse_id FROM scm.delivery_orders
                          WHERE do_number = ANY(${["HC-DO-2609-201", "HC-DO-2609-303", "HC-DO-2610-231", "HC-DO-2610-396", "HC-DO-2610-401", "HC-DO-2610-086", "HC-DO-2610-290", "HC-DO-2609-034"]}::text[])`;
    const [dsx] = await tx`SELECT count(DISTINCT d.id)::int AS dos, count(m.id)::int AS outs, coalesce(sum(m.qty),0)::float8 AS units,
                                  count(DISTINCT d.id) FILTER (WHERE m.id IS NULL)::int AS dos_no_out
                             FROM scm.delivery_orders d LEFT JOIN scm.inventory_movements m ON m.source_doc_id = d.id AND m.source_doc_type = 'DO' AND m.movement_type = 'OUT'
                            WHERE d.company_id = 1 AND coalesce(d.is_dropship,false) = true AND upper(coalesce(d.status::text,'')) <> 'CANCELLED'`;
    console.log(`DROPSHIP DOs company 1: ${dsx.dos} DOs, ${dsx.outs} stock OUT movements (${dsx.units} units), ${dsx.dos_no_out} DOs with no OUT`);
    const dsl = await tx`SELECT d.do_number, d.created_at, m.item_code, m.qty::float8 AS q, coalesce(m.variant_key,'') AS vk FROM scm.delivery_orders d JOIN scm.inventory_movements m ON m.source_doc_id = d.id AND m.source_doc_type = 'DO' AND m.movement_type = 'OUT'
                          WHERE d.company_id = 1 AND coalesce(d.is_dropship,false) = true AND upper(coalesce(d.status::text,'')) <> 'CANCELLED' ORDER BY d.created_at LIMIT 40`;
    for (const x of dsl) console.log(`  DROPSHIP OUT ${x.do_number} ${fmt(x.created_at)} ${x.item_code} x${x.q} ${JSON.stringify(x.vk)}`);
    for (const d of dchk) console.log(`DO CHECK ${d.do_number} status ${d.st} dropship ${d.ds} company ${d.company_id}`);
    const [fd] = await tx`SELECT pg_get_functiondef('scm.fn_reconcile_uncosted_out'::regproc) AS d`.catch(() => [{ d: "n/a" }]);
    console.log(`RECONCILE WHERE: ${(fd.d.match(/WHERE[\s\S]{0,900}?ORDER BY/g) ?? []).map((x) => x.replace(/\s+/g, " ")).join(" ## ")}`);
    for (const cs of CASES.filter(() => process.env.SKIP_CASES !== "1")) {
      try { await runCase(tx, cs); } catch (e) { console.log(`  CASE ${cs.tag} FAILED: ${e.message}`); throw e; }
    }
  });
} catch (e) {
  console.error(`READ FAILED: ${e.message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
