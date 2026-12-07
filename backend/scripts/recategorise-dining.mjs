#!/usr/bin/env node
/* Move every SKU whose code or name says DINING into the DINING category, and
   restamp open sales lines of DINING SKUs whose item_group is still stale
   (`others`, written before the category existed) to `dining`, so Houzs binds
   them SO -> PO and never pools them.

   OWNER 2026-12-07:
     「dining in others 的我需要fix下来SO to PO 就是直接fix 不可以被分配给别人
       直接hardbinding」
     「然后dining category开出来 然后把现有sku 全部写着dining的swap进去」
   Products of BOTH companies move (the category is per product). Binding is
   company 1 only (HARD_BOUND_COMPANY_ID); a 2990 dining line still pools.

   WHY A DATA RUN AND NOT A NEW RULE. item_group is already the one input every
   binding reader uses (isHardBoundLine), and every write stamps it from the
   SKU's category ("SKU wins", docs/bugs/0514). Repairing the product and the
   stale lines keeps one source of truth. Same shape as #3864.

   WHAT IT WRITES, in ONE transaction, per company:
   1. The category-swap rule (scm/shared/category-swap.ts, lib/model-category-move.ts):
      a SKU in a model moves only with its model, and the model takes all its
      SKUs (listed when one does not itself say DINING). A model whose code
      already has a DINING model in the company is refused and listed.
      SERVICE SKUs are held back and listed.
   2. item_group = 'dining' on open SO lines (not cancelled, SO not terminal)
      of every DINING SKU after step 1. The variant key of `dining` and
      `others` is the same (shared/variant-key.ts), so no stock bucket moves.
   3. One allocation recompute request (stock_allocation_recompute_queue GLOBAL).
   Refused for a company with moves when DINING has no account binding there
   (scm.acc_item_group_accounts): its invoices would refuse to post.

   WHAT IT DOES NOT DO: products that look like dining without saying it
   (table, chair, bench ...) are LISTED for the owner, never moved. Closed
   orders, PO / DO / invoice lines, prices, costs and stock are not touched.

   MODE=plan (default) runs the writes inside a transaction and rolls back.
   MODE=apply requires CONFIRM="MOVE DINING SKUS".
   After apply, a FRESH connection re-reads every planned product, model and
   line and asserts category 'DINING' / item_group 'dining', same code.

   RE-RUN: idempotent. Moved products are DINING and restamped lines are
   `dining`, so neither is selected again; the recompute request is an upsert. */
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import {
  DINING_CATEGORY, DINING_GROUP, diningHints, saysDining, planProductMoves, linesToRestamp, flipRisk,
} from "./lib/dining-line-group.mjs";

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error("DATABASE_URL missing"); process.exit(2); }
const APPLY = (process.env.MODE || "plan").toLowerCase() === "apply";
const CONFIRM_PHRASE = "MOVE DINING SKUS";
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}
const BOUND_COMPANY = 1;
const TERMINAL = ["CANCELLED", "CLOSED", "SHIPPED", "DELIVERED", "INVOICED", "DRAFT"];
const GH = !!process.env.GITHUB_ACTIONS;
const say = (m = "") => console.log(GH ? `::notice::${m}` : m);
const cut = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const up = (s) => String(s ?? "").trim().toUpperCase();
class Rollback extends Error {}

async function companyPlan(tx, co, label) {
  say("");
  say(`################ company ${co} (${label}) ################`);
  const [acct] = await tx`SELECT COUNT(*)::int AS n FROM scm.acc_item_group_accounts
    WHERE company_id = ${co} AND group_code = ${DINING_CATEGORY}`;
  const [reg] = await tx`SELECT is_active FROM scm.acc_item_groups WHERE code = ${DINING_CATEGORY}`;
  say(`DINING registry row: ${reg ? (reg.is_active ? "active" : "INACTIVE") : "MISSING"}; account binding in this company: ${acct.n ? "yes" : "NO"}`);

  const products = await tx`
    SELECT p.id::text AS id, btrim(p.code) AS code, p.name, p.category::text AS category, p.status,
           p.model_id::text AS model_id, m.model_code, m.name AS model_name, m.category::text AS model_category
      FROM scm.mfg_products p
      LEFT JOIN scm.product_models m ON m.id = p.model_id AND m.company_id = ${co}
     WHERE p.company_id = ${co}`;
  const taken = new Set((await tx`SELECT upper(btrim(model_code)) AS c FROM scm.product_models
    WHERE company_id = ${co} AND category::text = ${DINING_CATEGORY}`).map((r) => r.c));
  const lines = await tx`
    SELECT i.id::text AS id, i.doc_no, upper(btrim(i.item_code)) AS item_code, i.item_group,
           i.qty::numeric AS qty, i.stock_status, i.stock_qty_ready,
           COALESCE((SELECT SUM(p.received_qty) FROM scm.purchase_order_items p
                      JOIN scm.purchase_orders po ON po.id = p.purchase_order_id AND po.company_id = ${co}
                     WHERE p.company_id = ${co} AND p.so_item_id = i.id
                       AND upper(COALESCE(po.status::text, '')) <> 'CANCELLED'), 0)::numeric AS po_received,
           (SELECT COUNT(*) FROM scm.purchase_order_items p
             WHERE p.company_id = ${co} AND p.so_item_id = i.id)::int AS po_lines
      FROM scm.mfg_sales_order_items i
      JOIN scm.mfg_sales_orders h ON h.doc_no = i.doc_no AND h.company_id = ${co}
     WHERE i.company_id = ${co} AND i.cancelled = false
       AND upper(COALESCE(h.status::text, '')) <> ALL(${TERMINAL})`;
  const openByCode = new Map();
  for (const l of lines) openByCode.set(l.item_code, (openByCode.get(l.item_code) ?? 0) + 1);
  const open = (code) => openByCode.get(up(code)) ?? 0;
  say(`products: ${products.length}; already ${DINING_CATEGORY}: ${products.filter((p) => up(p.category) === DINING_CATEGORY).length}; open SO lines: ${lines.length}`);

  const mv = planProductMoves(products, taken);
  const skuMoves = [...mv.models.flatMap((m) => m.skus.filter((s) => up(s.category) !== DINING_CATEGORY)), ...mv.loose];
  say("");
  say(`MOVE TO ${DINING_CATEGORY}: ${skuMoves.length} SKU(s) (${mv.loose.length} without a model, ${mv.models.length} model(s) taking ${skuMoves.length - mv.loose.length} SKU(s))`);
  say("company  code                         from_category     open_SO_lines  model         name");
  for (const p of [...skuMoves].sort((a, b) => a.code.localeCompare(b.code))) {
    say(`${String(co).padEnd(8)} ${cut(p.code, 28).padEnd(28)} ${String(p.category).padEnd(17)} ${String(open(p.code)).padStart(13)}  ${cut(p.model_code ?? "-", 12).padEnd(12)}  ${cut(p.name, 60)}${saysDining(p) ? "" : "   <- does not say DINING, moves with its model"}`);
  }
  for (const m of mv.models) say(`  model ${m.model_code} (${m.from} -> ${DINING_CATEGORY}): ${m.skus.length} SKU(s)`);
  for (const m of mv.refusedModels) say(`  REFUSED model ${m.model_code}: a ${DINING_CATEGORY} model with this code already exists in company ${co}`);
  if (mv.heldBack.length) {
    say(`HELD BACK (say DINING but are SERVICE; not moved): ${mv.heldBack.length}`);
    for (const p of mv.heldBack) say(`  ${cut(p.code, 28).padEnd(28)} ${String(p.category).padEnd(10)} open=${open(p.code)}  ${cut(p.name, 60)}`);
  }

  const lookalikes = products
    .filter((p) => up(p.category) !== DINING_CATEGORY && !saysDining(p) && !skuMoves.some((s) => s.id === p.id))
    .map((p) => ({ ...p, hints: diningHints(`${p.code} ${p.name ?? ""} ${p.model_name ?? ""}`) }))
    .filter((p) => p.hints.length);
  say("");
  say(`OWNER REVIEW - look like dining but do not say DINING (NOT moved): ${lookalikes.length}`);
  say("company  code                         category          open_SO_lines  matched        name");
  for (const p of lookalikes.sort((a, b) => open(b.code) - open(a.code) || a.code.localeCompare(b.code))) {
    say(`${String(co).padEnd(8)} ${cut(p.code, 28).padEnd(28)} ${String(p.category).padEnd(17)} ${String(open(p.code)).padStart(13)}  ${p.hints.join(",").padEnd(13)}  ${cut(p.name, 60)}`);
  }

  if (skuMoves.length && !acct.n) {
    say(`REFUSED product moves in company ${co}: ${DINING_CATEGORY} has no account binding here, so a moved SKU's invoice would refuse to post. Bind it on Accounting -> Item Groups first. Lines of SKUs already ${DINING_CATEGORY} are still restamped.`);
  }
  const refused = skuMoves.length > 0 && !acct.n;
  if (refused) { skuMoves.length = 0; mv.models.length = 0; }

  const modelIds = mv.models.map((m) => m.model_id);
  const movedModels = modelIds.length ? await tx`UPDATE scm.product_models SET category = ${DINING_CATEGORY}
    WHERE company_id = ${co} AND id::text = ANY(${modelIds}) AND category::text <> ${DINING_CATEGORY} RETURNING id::text AS id` : [];
  const skuIds = skuMoves.map((p) => p.id);
  const movedSkus = skuIds.length ? await tx`UPDATE scm.mfg_products SET category = ${DINING_CATEGORY}, updated_at = now()
    WHERE company_id = ${co} AND id::text = ANY(${skuIds}) AND category::text <> ${DINING_CATEGORY} RETURNING id::text AS id` : [];
  say(`written in this transaction: ${movedModels.length} model(s), ${movedSkus.length} SKU(s)`);

  const catByCode = new Map(products.map((p) => [up(p.code), skuIds.includes(p.id) ? DINING_CATEGORY : p.category]));
  const targets = linesToRestamp(lines, catByCode);
  const diningLines = lines.filter((l) => up(catByCode.get(l.item_code)) === DINING_CATEGORY);
  const groups = (rows) => {
    const m = new Map();
    for (const r of rows) m.set(r.item_group ?? "(null)", (m.get(r.item_group ?? "(null)") ?? 0) + 1);
    return [...m].map(([g, n]) => `${g}=${n}`).join("  ") || "none";
  };
  say("");
  say(`OPEN SO LINES TO RESTAMP to '${DINING_GROUP}': ${targets.length} / ${diningLines.length} open lines on a ${DINING_CATEGORY} SKU (current group: ${groups(targets)})`);
  const bound = co === BOUND_COMPANY;
  const risk = new Map();
  for (const t of targets) { t.risk = bound ? flipRisk(t) : "pooled-company-no-binding"; risk.set(t.risk, (risk.get(t.risk) ?? 0) + 1); }
  say(`by stock effect: ${[...risk].map(([k, n]) => `${k}=${n}`).join("  ") || "none"}`);
  say("doc_no            item_code                    qty  status    ready po_lines po_rcvd  effect");
  for (const t of [...targets].sort((a, b) => a.risk.localeCompare(b.risk) || a.doc_no.localeCompare(b.doc_no))) {
    say(`${cut(t.doc_no, 17).padEnd(17)} ${cut(t.item_code, 28).padEnd(28)} ${String(Number(t.qty)).padStart(3)}  ${String(t.stock_status ?? "-").padEnd(9)} ${String(Number(t.stock_qty_ready ?? 0)).padStart(5)} ${String(t.po_lines).padStart(8)} ${String(Number(t.po_received)).padStart(7)}  ${t.risk}`);
  }
  const ids = targets.map((t) => t.id);
  const restamped = ids.length ? await tx`UPDATE scm.mfg_sales_order_items SET item_group = ${DINING_GROUP}
    WHERE company_id = ${co} AND id::text = ANY(${ids}) AND item_group IS DISTINCT FROM ${DINING_GROUP}
    RETURNING id::text AS id` : [];
  say(`restamped in this transaction: ${restamped.length} / ${targets.length}`);
  return {
    co,
    refused,
    products: skuMoves.map((p) => ({ id: p.id, code: p.code })),
    models: mv.models.map((m) => m.model_id),
    lines: targets.map((t) => ({ id: t.id, item_code: t.item_code, doc_no: t.doc_no })),
  };
}

async function verify(results) {
  const v = postgres(DSN, { ssl: "require", prepare: false, max: 1 });
  let bad = 0;
  try {
    for (const r of results) {
      const ps = r.products.length ? await v`SELECT id::text AS id, btrim(code) AS code, category::text AS category FROM scm.mfg_products
        WHERE company_id = ${r.co} AND id::text = ANY(${r.products.map((p) => p.id)})` : [];
      const pById = new Map(ps.map((p) => [p.id, p]));
      const pBad = r.products.filter((p) => pById.get(p.id)?.category !== DINING_CATEGORY || pById.get(p.id)?.code !== p.code);
      const ms = r.models.length ? await v`SELECT id::text AS id, category::text AS category FROM scm.product_models
        WHERE company_id = ${r.co} AND id::text = ANY(${r.models})` : [];
      const mBad = r.models.filter((id) => ms.find((m) => m.id === id)?.category !== DINING_CATEGORY);
      const ls = r.lines.length ? await v`SELECT id::text AS id, upper(btrim(item_code)) AS item_code, item_group FROM scm.mfg_sales_order_items
        WHERE company_id = ${r.co} AND id::text = ANY(${r.lines.map((l) => l.id)})` : [];
      const lById = new Map(ls.map((l) => [l.id, l]));
      const lBad = r.lines.filter((l) => lById.get(l.id)?.item_group !== DINING_GROUP || lById.get(l.id)?.item_code !== l.item_code);
      say(`VERIFY company ${r.co} (fresh connection): SKUs ${r.products.length - pBad.length}/${r.products.length} DINING, models ${r.models.length - mBad.length}/${r.models.length} DINING, lines ${r.lines.length - lBad.length}/${r.lines.length} '${DINING_GROUP}'`);
      for (const p of pBad.slice(0, 20)) say(`  MISMATCH SKU ${p.code} -> ${JSON.stringify(pById.get(p.id) ?? null)}`);
      for (const l of lBad.slice(0, 20)) say(`  MISMATCH line ${l.doc_no} ${l.item_code} -> ${JSON.stringify(lById.get(l.id) ?? null)}`);
      bad += pBad.length + mBad.length + lBad.length;
    }
  } finally {
    await v.end({ timeout: 5 });
  }
  if (bad) process.exitCode = 1;
}

async function main() {
  const sql = postgres(DSN, { ssl: "require", prepare: false, max: 1 });
  const results = [];
  try {
    await sql.begin(async (tx) => {
      say(`=== DINING category move + open-line restamp - ${APPLY ? "APPLY" : "PLAN (rolled back)"} ===`);
      const companies = await tx`SELECT id::int AS id, code FROM public.companies ORDER BY id`;
      for (const c of companies) results.push(await companyPlan(tx, c.id, c.code));
      if (results.some((r) => r.lines?.length || r.products?.length)) {
        await tx`INSERT INTO scm.stock_allocation_recompute_queue (job_key, request_token, requested_at, reason)
          VALUES ('GLOBAL', ${randomUUID()}, now(), ${"dining SKUs and lines moved to DINING (owner 2026-12-07)"})
          ON CONFLICT (job_key) DO UPDATE SET request_token = EXCLUDED.request_token,
            requested_at = EXCLUDED.requested_at, reason = EXCLUDED.reason`;
        say("allocation recompute requested in this transaction");
      }
      say("");
      say(`SUMMARY: ${results.map((r) => `company ${r.co}: ${r.refused ? "product moves REFUSED (no account binding), " : ""}${r.products.length} SKU(s), ${r.models.length} model(s), ${r.lines.length} open line(s)`).join(" | ")}`);
      if (!APPLY) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
    say(`PLAN ONLY: rolled back. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
  } finally {
    await sql.end({ timeout: 5 });
  }
  if (APPLY) await verify(results);
}

main().catch((e) => { console.error(e?.message ?? e); process.exit(1); });
