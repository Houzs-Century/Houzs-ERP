// relink-surplus-po-links.mjs — move the surplus PO links of over-ordered SO
// lines to the same-spec orders that actually draw those POs. Plan by default.
//
// ── WHY ──────────────────────────────────────────────────────────────────────
// MRP linked a second / third PO to a pooled line whose own PO had gone to an
// earlier-dated order of the same bucket (2990-SO-2609-004 TRION-(K) showed three
// POs). The goods total was right; only the link was on the wrong order, so the
// PO print and purchasing reports named the wrong SO. Owner approved the list
// 2026-12-17 ("ok"). Each target names the PO line, its current SO line and the
// SO line it moves to; nothing else is touched.
//
// ── WHAT IT WRITES ───────────────────────────────────────────────────────────
// purchase_order_items.so_item_id only, one row per target, guarded on company,
// the current link, nothing received yet, a live PO, and a same-company,
// same-item, live target line that has no live PO of its own. Qty, price and
// dates are untouched. Then the allocation recompute is queued.
//
// Public repository: output carries doc numbers and item codes only.
//
// ── HOW TO RUN ───────────────────────────────────────────────────────────────
//   MODE=plan (default): reads and prints the plan.
//   MODE=apply CONFIRM="RELINK SURPLUS PO LINKS": writes, then re-reads every
//   target on a FRESH connection and checks its shape.
//
// RE-RUN: idempotent. A target already linked to its new line plans NOTHING;
// a target whose current link moved since the plan is skipped.
// Reversal: set so_item_id back to the "from" line printed in the plan.
import "./lib/public-log-guard.mjs";
import postgres from "postgres";

const CONFIRM_PHRASE = "RELINK SURPLUS PO LINKS";
const MODE = (process.env.MODE ?? "plan").toLowerCase();
const url = process.env.DATABASE_URL;
if (!url) { console.error("REFUSED: DATABASE_URL not set."); process.exit(2); }
if (MODE === "apply" && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}" — refusing, nothing was read or written.`);
  process.exit(2);
}
const APPLY = MODE === "apply";
const notice = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);

const TARGETS = [
  { co: 2, po: "2990-PO-2612-020", poLine: "a76c77ab-465b-4b36-8b41-ecbd082ade00", from: "36fa5d5b-1946-423c-a9ed-e236121e4efb", to: "639dea81-3ef6-40f2-b6bf-f570d071b3cd" },
  { co: 2, po: "2990-PO-2612-038", poLine: "4207d10c-39c0-4d0b-a06f-af2ae6bd4a06", from: "36fa5d5b-1946-423c-a9ed-e236121e4efb", to: "14db2ebf-fcc3-4dcd-9140-f6ff8e9c41df" },
  { co: 2, po: "2990-PO-2612-054", poLine: "459c0b6f-e788-49ac-ab87-4c5f212a2c3c", from: "822eb9a0-5042-44a7-9284-02895c5039b0", to: "a0aa3ad2-92b3-4ac5-a365-9df2c30d7da2" },
  { co: 2, po: "2990-PO-2612-057", poLine: "8a8f93cc-d9be-49a4-975a-d060e1cd46c1", from: "ed10e96e-8985-4bd7-807f-e465845b25f6", to: "6f263b21-7d84-4995-8359-a8859cd086c1" },
  { co: 2, po: "2990-PO-2612-057", poLine: "25465d8d-0f8b-4a45-ac2f-aaae5ef2184e", from: "39b37a0f-7c06-4ef5-baaf-77d02748d9bb", to: "fdd1e8dd-d773-4187-9fda-06a35777724d" },
  { co: 2, po: "2990-PO-2612-118", poLine: "aad699cb-d102-4db9-9d6b-17167e7356cf", from: "cab629d5-d1b6-4be7-af30-d6228499b461", to: "1908ddc0-001c-4e42-b159-3e88c24e8491" },
  { co: 1, po: "HC-PO-2612-089", poLine: "78e2c3bb-468b-48d0-a3b0-30a0e55e9fed", from: "d04e700a-09aa-488b-abe7-e40e3d7b6e05", to: "7991788e-9665-48eb-866d-960400643123" },
];
const LIVE_SO = ["CONFIRMED", "IN_PRODUCTION", "READY_TO_SHIP"];

async function planOne(tx, t) {
  const [r] = await tx`
    SELECT pi.so_item_id, pi.item_code, coalesce(pi.received_qty, 0)::int AS rcv, po.po_number, po.status::text AS po_status,
           f.doc_no AS from_so, f.item_code AS from_item,
           g.doc_no AS to_so, g.item_code AS to_item, g.cancelled AS to_cancelled, gs.status::text AS to_status,
           (SELECT count(*)::int FROM scm.purchase_order_items p2 JOIN scm.purchase_orders q2 ON q2.id = p2.purchase_order_id
             WHERE p2.company_id = ${t.co} AND p2.so_item_id = g.id AND p2.id <> pi.id AND q2.status::text NOT IN ('CANCELLED', 'DRAFT')) AS to_other_pos
      FROM scm.purchase_order_items pi
      JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id AND po.company_id = ${t.co}
      LEFT JOIN scm.mfg_sales_order_items f ON f.id = ${t.from} AND f.company_id = ${t.co}
      LEFT JOIN scm.mfg_sales_order_items g ON g.id = ${t.to} AND g.company_id = ${t.co}
      LEFT JOIN scm.mfg_sales_orders gs ON gs.company_id = g.company_id AND gs.doc_no = g.doc_no
     WHERE pi.id = ${t.poLine} AND pi.company_id = ${t.co}`;
  if (!r) return { status: "SKIP", why: "PO line not found in its company" };
  const label = `${r.po_number} ${r.item_code}: ${r.from_so ?? "?"} -> ${r.to_so ?? "?"}`;
  if (r.so_item_id === t.to) return { status: "NOTHING", label, why: "already linked" };
  const why = [];
  if (r.po_number !== t.po) why.push(`PO is ${r.po_number}`);
  if (r.so_item_id !== t.from) why.push("current link moved since the plan");
  if (r.rcv > 0) why.push("already received");
  if (["CANCELLED", "DRAFT", "RECEIVED"].includes(r.po_status)) why.push(`PO is ${r.po_status}`);
  if (!r.to_so || r.to_cancelled || !LIVE_SO.includes(r.to_status)) why.push("target line not live");
  if (r.to_item !== r.item_code || r.from_item !== r.item_code) why.push("item differs");
  if (r.to_other_pos > 0) why.push("target line already has a PO");
  return { status: why.length ? "SKIP" : "RELINK", label, why: why.join("; ") };
}

const sql = postgres(url, { ssl: "require", prepare: false, max: 1 });
let failed = false;
try {
  notice(`RELINK SURPLUS PO LINKS — ${TARGETS.length} approved targets — ${APPLY ? "APPLY (writes will be COMMITTED)" : "PLAN (nothing is written)"}`);
  const plans = await sql.begin("READ ONLY", async (tx) => {
    const out = [];
    // eslint-disable-next-line no-await-in-loop -- seven approved targets, one read each
    for (const t of TARGETS) out.push({ t, p: await planOne(tx, t) });
    return out;
  });
  for (const { p } of plans) console.log([p.status, p.label ?? "-", p.why || "-"].join("\t"));
  const todo = plans.filter((x) => x.p.status === "RELINK");
  notice(`PLAN: ${todo.length} to relink, ${plans.filter((x) => x.p.status === "SKIP").length} skipped, ${plans.filter((x) => x.p.status === "NOTHING").length} nothing to do`);
  if (plans.some((x) => x.p.status === "SKIP")) failed = true;
  if (!APPLY) {
    console.log(`\nPLAN ONLY — nothing was written. To apply: MODE=apply CONFIRM="${CONFIRM_PHRASE}"`);
  } else if (todo.length) {
    await sql.begin(async (tx) => {
      for (const { t } of todo) {
        // eslint-disable-next-line no-await-in-loop -- one guarded row per approved target
        const res = await tx`UPDATE scm.purchase_order_items SET so_item_id = ${t.to}
                              WHERE id = ${t.poLine} AND company_id = ${t.co} AND so_item_id = ${t.from}
                                AND coalesce(received_qty, 0) = 0`;
        if (res.count !== 1) throw new Error(`${t.po}: guarded update touched ${res.count} rows, rolled back`);
      }
      await tx`INSERT INTO scm.stock_allocation_recompute_queue (job_key, requested_at, reason)
               VALUES ('GLOBAL', now(), ${"relink-surplus-po-links: PO links moved to the orders that draw them"})
               ON CONFLICT (job_key) DO UPDATE SET request_token = gen_random_uuid(),
                 requested_at = EXCLUDED.requested_at, reason = EXCLUDED.reason`;
    });
    console.log(`APPLIED ${todo.length} relink(s); allocation recompute requested.`);
    await sql.end();
    const v = postgres(url, { ssl: "require", prepare: false, max: 1 });
    console.log("\nVERIFY (fresh connection)");
    for (const { t } of todo) {
      // eslint-disable-next-line no-await-in-loop -- one read per applied target
      const [r] = await v`SELECT pi.so_item_id, coalesce(pi.received_qty, 0)::int AS rcv,
                                (SELECT count(*)::int FROM scm.purchase_order_items x JOIN scm.purchase_orders q ON q.id = x.purchase_order_id
                                  WHERE x.company_id = ${t.co} AND x.so_item_id = ${t.from} AND q.status::text NOT IN ('CANCELLED', 'DRAFT')) AS from_left
                           FROM scm.purchase_order_items pi WHERE pi.id = ${t.poLine} AND pi.company_id = ${t.co}`;
      const ok = r && r.so_item_id === t.to && r.from_left >= 1;
      console.log(`  ${t.po}: ${ok ? "ok (linked to its new line; the old line keeps its own PO)" : "SHAPE PROBLEM"}`);
      if (!ok) failed = true;
    }
    await v.end();
  }
} catch (e) {
  console.error(`FAILED: ${e.message}`);
  failed = true;
} finally {
  await sql.end().catch(() => {});
}
if (failed) process.exitCode = 1;
