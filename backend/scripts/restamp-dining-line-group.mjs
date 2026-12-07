#!/usr/bin/env node
/* Restamp open Houzs sales lines of DINING products from a stale item_group
   (`others`, migrated from AutoCount before the DINING category existed) to
   `dining`, so the allocator binds them SO -> PO and never pools them.

   OWNER 2026-12-07: 「dining in others 的我需要fix下来SO to PO 就是直接fix
   不可以被分配给别人 直接hardbinding」. Company 1 only (hard binding is
   Houzs-only; 2990 pools).

   WHY A DATA RUN AND NOT A NEW RULE. item_group is already the one input every
   binding reader uses (isHardBoundLine), and every write stamps it from the
   SKU's category ("SKU wins", docs/bugs/0514). The stale value exists only on
   lines written before DINING existed. Repairing those lines keeps one source
   of truth; teaching ~20 readers to also look up the product would be a
   second one. Same shape as the Sofa Accessory run (#3864).

   WHAT IT WRITES, in ONE transaction:
   1. item_group = 'dining' on company-1 SO lines that are not cancelled, whose
      SO is not terminal, and whose SKU is DINING in scm.mfg_products of
      company 1. Nothing else on the line changes; the variant key of `dining`
      and `others` is the same (shared/variant-key.ts), so no stock bucket moves.
   2. One allocation recompute request (scm.stock_allocation_recompute_queue,
      GLOBAL), drained by the Worker's five-minute cron.

   WHAT IT DOES NOT DO: it never changes a product's category. Products filed
   under OTHERS whose code or name looks like dining are LISTED for the owner.

   MODE=plan (default) runs the writes inside a transaction and rolls back.
   MODE=apply requires CONFIRM="BIND DINING LINES".
   After apply, a FRESH connection re-reads every planned line and asserts its
   item_group is exactly 'dining' and its item_code is unchanged.

   RE-RUN: idempotent. A restamped line already says `dining` and is not
   selected again; the recompute request is an upsert on one row. */
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { DINING_CATEGORY, DINING_GROUP, diningHints, linesToRestamp, flipRisk } from "./lib/dining-line-group.mjs";

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error("DATABASE_URL missing"); process.exit(2); }
const APPLY = (process.env.MODE || "plan").toLowerCase() === "apply";
const CONFIRM_PHRASE = "BIND DINING LINES";
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}
const CO = 1;
const TERMINAL = ["CANCELLED", "CLOSED", "SHIPPED", "DELIVERED", "INVOICED", "DRAFT"];
const GH = !!process.env.GITHUB_ACTIONS;
const say = (m = "") => console.log(GH ? `::notice::${m}` : m);
const cut = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
class Rollback extends Error {}

async function openLines(tx) {
  return tx`
    SELECT i.id::text AS id, i.doc_no, h.status AS so_status, upper(btrim(i.item_code)) AS item_code,
           i.item_group, i.qty::numeric AS qty, i.stock_status, i.stock_qty_ready,
           COALESCE((SELECT SUM(p.received_qty) FROM scm.purchase_order_items p
                      JOIN scm.purchase_orders po ON po.id = p.purchase_order_id AND po.company_id = ${CO}
                     WHERE p.company_id = ${CO} AND p.so_item_id = i.id
                       AND upper(COALESCE(po.status, '')) NOT IN ('CANCELLED')), 0)::numeric AS po_received,
           (SELECT COUNT(*) FROM scm.purchase_order_items p
             WHERE p.company_id = ${CO} AND p.so_item_id = i.id)::int AS po_lines
      FROM scm.mfg_sales_order_items i
      JOIN scm.mfg_sales_orders h ON h.doc_no = i.doc_no AND h.company_id = ${CO}
     WHERE i.company_id = ${CO} AND i.cancelled = false
       AND upper(COALESCE(h.status, '')) <> ALL(${TERMINAL})`;
}

async function plan(tx) {
  say(`=== Dining hard binding restamp - ${APPLY ? "APPLY" : "PLAN (rolled back)"} - company ${CO} ===`);
  const products = await tx`SELECT upper(btrim(code)) AS code, name, category::text AS category, status
    FROM scm.mfg_products WHERE company_id = ${CO}`;
  const catByCode = new Map(products.map((p) => [p.code, p.category]));
  const dining = products.filter((p) => String(p.category).toUpperCase() === DINING_CATEGORY);
  say(`products: ${products.length} in company ${CO}; ${dining.length} are ${DINING_CATEGORY}`);

  const lines = await openLines(tx);
  const groupCount = (rows) => {
    const m = new Map();
    for (const r of rows) m.set(r.item_group ?? "(null)", (m.get(r.item_group ?? "(null)") ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]).map(([g, n]) => `${g}=${n}`).join("  ");
  };
  const diningLines = lines.filter((l) => String(catByCode.get(l.item_code) ?? "").toUpperCase() === DINING_CATEGORY);
  say(`open SO lines: ${lines.length}; of them on a ${DINING_CATEGORY} SKU: ${diningLines.length} (by item_group: ${groupCount(diningLines)})`);

  const targets = linesToRestamp(lines, catByCode);
  say(`TO RESTAMP: ${targets.length} / ${diningLines.length} open dining lines (by current item_group: ${groupCount(targets)})`);
  const risk = new Map();
  for (const t of targets) { t.risk = flipRisk(t); risk.set(t.risk, (risk.get(t.risk) ?? 0) + 1); }
  say(`by stock effect: ${[...risk].map(([k, n]) => `${k}=${n}`).join("  ") || "(none)"}`);
  say("");
  say("doc_no            line_id   item_code                 qty  status    ready  po_lines po_rcvd  effect");
  for (const t of [...targets].sort((a, b) => a.risk.localeCompare(b.risk) || a.doc_no.localeCompare(b.doc_no))) {
    say(`${cut(t.doc_no, 17).padEnd(17)} ${t.id.padEnd(9)} ${cut(t.item_code, 25).padEnd(25)} ${String(Number(t.qty)).padStart(3)}  ${String(t.stock_status ?? "-").padEnd(9)} ${String(Number(t.stock_qty_ready ?? 0)).padStart(5)}  ${String(t.po_lines).padStart(8)} ${String(Number(t.po_received)).padStart(7)}  ${t.risk}`);
  }

  say("");
  const others = products.filter((p) => String(p.category).toUpperCase() === "OTHERS");
  const openByCode = new Map();
  for (const l of lines) openByCode.set(l.item_code, (openByCode.get(l.item_code) ?? 0) + 1);
  const review = others.map((p) => ({ ...p, hints: diningHints(`${p.code} ${p.name ?? ""}`) })).filter((p) => p.hints.length);
  say(`OWNER REVIEW - products in OTHERS whose code or name looks like dining: ${review.length} / ${others.length} OTHERS products (not changed by this script)`);
  say("code                      status    open_lines  matched  name");
  for (const p of review.sort((a, b) => (openByCode.get(b.code) ?? 0) - (openByCode.get(a.code) ?? 0) || a.code.localeCompare(b.code))) {
    say(`${cut(p.code, 25).padEnd(25)} ${String(p.status ?? "-").padEnd(9)} ${String(openByCode.get(p.code) ?? 0).padStart(10)}  ${p.hints.join(",").padEnd(8)} ${cut(p.name, 60)}`);
  }

  const stale = new Map();
  for (const l of lines) {
    const cat = String(catByCode.get(l.item_code) ?? "").toUpperCase();
    if (["SOFA", "BEDFRAME", "FABRIC_ACCESSORY"].includes(cat) && String(l.item_group ?? "").toLowerCase() !== cat.toLowerCase()) {
      const k = `${cat}<-${l.item_group ?? "(null)"}`;
      stale.set(k, (stale.get(k) ?? 0) + 1);
    }
  }
  say(`for information, other hard-bound categories with a stale line group (not changed): ${[...stale].map(([k, n]) => `${k}=${n}`).join("  ") || "none"}`);

  if (!targets.length) return { targets };
  const ids = targets.map((t) => t.id);
  const moved = await tx`UPDATE scm.mfg_sales_order_items SET item_group = ${DINING_GROUP}
    WHERE company_id = ${CO} AND id::text = ANY(${ids}) AND item_group IS DISTINCT FROM ${DINING_GROUP}
    RETURNING id::text AS id`;
  say(`restamped in this transaction: ${moved.length} / ${targets.length}`);
  const token = randomUUID();
  await tx`INSERT INTO scm.stock_allocation_recompute_queue (job_key, request_token, requested_at, reason)
    VALUES ('GLOBAL', ${token}, now(), ${"dining lines restamped to hard binding (owner 2026-12-07)"})
    ON CONFLICT (job_key) DO UPDATE SET request_token = EXCLUDED.request_token,
      requested_at = EXCLUDED.requested_at, reason = EXCLUDED.reason`;
  say("allocation recompute requested in this transaction");
  return { targets, moved: moved.length };
}

async function verify(targets) {
  const v = postgres(DSN, { ssl: "require", prepare: false, max: 1 });
  try {
    const rows = await v`SELECT id::text AS id, upper(btrim(item_code)) AS item_code, item_group
      FROM scm.mfg_sales_order_items WHERE company_id = ${CO} AND id::text = ANY(${targets.map((t) => t.id)})`;
    const byId = new Map(rows.map((r) => [r.id, r]));
    const bad = targets.filter((t) => {
      const r = byId.get(t.id);
      return !r || r.item_group !== DINING_GROUP || r.item_code !== t.item_code;
    });
    say(`VERIFY (fresh connection): ${targets.length - bad.length} / ${targets.length} lines read item_group='${DINING_GROUP}' with the same item_code`);
    if (bad.length) {
      for (const b of bad.slice(0, 20)) say(`  MISMATCH ${b.doc_no} ${b.id} ${b.item_code} -> ${JSON.stringify(byId.get(b.id) ?? null)}`);
      process.exitCode = 1;
    }
  } finally {
    await v.end({ timeout: 5 });
  }
}

async function main() {
  const sql = postgres(DSN, { ssl: "require", prepare: false, max: 1 });
  let result = null;
  try {
    await sql.begin(async (tx) => {
      result = await plan(tx);
      if (!APPLY) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
    say(`PLAN ONLY: rolled back. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
  } finally {
    await sql.end({ timeout: 5 });
  }
  if (APPLY && result?.targets?.length) await verify(result.targets);
}

main().catch((e) => { console.error(e?.message ?? e); process.exit(1); });
