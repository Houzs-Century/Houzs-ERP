// check-contacted-hold.mjs — READ-ONLY audit of the "contacted order keeps its
// goods" rule (owner 2026-12-04, PR #6277), Houzs (company 1) only.
//
// A Houzs order whose customer Delivery Planning already messaged (Delivery
// Status past "To Send Delivery Date", lib/contacted-orders.ts) must keep its
// goods, and must be served first when goods are freed or arrive, unless its
// delivery was postponed by more than 7 days. This lists:
//
//   A. contacted company-1 SO lines that are NOT READY (PENDING / PARTIAL)
//      while a NOT-contacted line of the same item + variant + warehouse holds
//      stock (READY / PARTIAL);
//   B. contacted company-1 orders the auto-allocator moved a line of to
//      PENDING / PARTIAL in the last 14 days (mfg_so_audit_log), with the lines
//      that are not READY now.
//
// Each row carries the dates the 7-day question needs: the order's customer
// date, the amended date, the line override, the first successful WhatsApp to
// the customer, and today's date in MYT. Document numbers, item codes and
// quantities only: no customer names, no money (public logs). One READ ONLY
// transaction; exits 0 for every answer, 1 only when a read fails.
import "./lib/public-log-guard.mjs";
import postgres from "postgres";
import { computeVariantKey, canonicalVariantKey } from "../src/scm/shared/variant-key.ts";

const url = process.env.DATABASE_URL;
if (!url) { console.error("REFUSED: DATABASE_URL not set."); process.exit(2); }
const CO = 1;
const NOT_YET_CONTACTED = ["To Send Delivery Date", "Not Sent (D)", "Not Sent (A)", "Invalid Data", "To Send Postage"];
const notice = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const sql = postgres(url, { ssl: "require", prepare: false, max: 1 });
const day = (v) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const daysBetween = (a, b) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 86400000) : null);

try {
  const r = await sql.begin("READ ONLY", async (tx) => {
    const today = (await tx`SELECT (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date::text AS d`)[0].d;
    const lines = await tx`
      SELECT s.id, s.doc_no, s.item_code, s.item_group, s.variants, s.qty::float8 AS qty,
             coalesce(s.warehouse_id, so.warehouse_id)::text AS wh_id, w.code AS wh,
             s.stock_status, coalesce(s.stock_qty_ready, 0)::float8 AS held, s.allocated_batch_no AS batch,
             s.line_delivery_date::text AS line_date, coalesce(s.line_delivery_date_overridden, false) AS line_overridden,
             so.customer_delivery_date::text AS cust_date, so.amended_delivery_date::text AS amended_date,
             CASE WHEN so.postage_converted_at IS NOT NULL THEN 'Converted to postage' ELSE coalesce(btrim(so.delivery_message_status), '') END AS msg_status,
             coalesce((SELECT SUM(di.qty) FROM scm.delivery_order_items di JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
                        WHERE di.so_item_id = s.id AND upper(coalesce(d.status::text, '')) NOT IN ('DRAFT', 'CANCELLED')), 0)::float8 AS delivered
      FROM scm.mfg_sales_order_items s
      JOIN scm.mfg_sales_orders so ON so.doc_no = s.doc_no AND so.company_id = s.company_id
      LEFT JOIN scm.warehouses w ON w.id = coalesce(s.warehouse_id, so.warehouse_id)
      WHERE s.company_id = ${CO} AND coalesce(s.cancelled, false) = false
        AND so.processing_date IS NOT NULL AND coalesce(so.on_hold, false) = false
        AND upper(coalesce(so.status::text, '')) NOT IN ('CANCELLED', 'CLOSED', 'SHIPPED', 'DELIVERED', 'INVOICED', 'DRAFT')
      ORDER BY s.doc_no, s.id`;
    const contactedDocs = [...new Set(lines.filter((l) => l.msg_status !== "" && !NOT_YET_CONTACTED.includes(l.msg_status)).map((l) => l.doc_no))];
    const firstSent = contactedDocs.length === 0 ? [] : await tx`
      SELECT doc_no, min(created_at) AT TIME ZONE 'Asia/Kuala_Lumpur' AS at
      FROM scm.wa_message_log WHERE doc_no = ANY(${contactedDocs}) AND success = true
      GROUP BY doc_no`;
    let flips = [];
    let flipErr = null;
    try {
      flips = contactedDocs.length === 0 ? [] : await tx`
        SELECT so_doc_no AS doc_no, (created_at AT TIME ZONE 'Asia/Kuala_Lumpur')::text AS at, field_changes::text AS changes
        FROM scm.mfg_so_audit_log
        WHERE so_doc_no = ANY(${contactedDocs}) AND source = 'auto-allocation'
          AND created_at > now() - interval '14 days'
          AND (field_changes::text LIKE '%PENDING%' OR field_changes::text LIKE '%PARTIAL%')
        ORDER BY created_at`;
    } catch (e) { flipErr = e.message; }
    let amends = [];
    try {
      amends = contactedDocs.length === 0 ? [] : await tx`
        SELECT so_doc_no AS doc_no, (created_at AT TIME ZONE 'Asia/Kuala_Lumpur')::text AS at, field_changes::text AS changes
        FROM scm.mfg_so_audit_log
        WHERE so_doc_no = ANY(${contactedDocs}) AND field_changes::text ILIKE '%amend%date%'
        ORDER BY created_at`;
    } catch { amends = []; }
    return { today, lines, contactedDocs, firstSent, flips, flipErr, amends };
  });

  const contacted = new Set(r.contactedDocs);
  const sentAt = new Map(r.firstSent.map((x) => [x.doc_no, day(x.at)]));
  const open = r.lines
    .map((l) => ({ ...l, need: l.qty - l.delivered, bucket: `${l.wh_id ?? "-"}|${l.item_code}|${canonicalVariantKey(computeVariantKey(l.item_group ?? null, l.variants ?? null))}` }))
    .filter((l) => l.need > 0);
  const holdersByBucket = new Map();
  for (const l of open) {
    if (contacted.has(l.doc_no) || !(l.held > 0) || !["READY", "PARTIAL"].includes(l.stock_status)) continue;
    (holdersByBucket.get(l.bucket) ?? holdersByBucket.set(l.bucket, []).get(l.bucket)).push(l);
  }
  const eff = (l) => (l.line_overridden && l.line_date ? l.line_date : l.amended_date ?? l.cust_date ?? l.line_date);
  const dates = (l) => [l.cust_date ?? "-", l.amended_date ?? "-", l.line_overridden ? l.line_date : "-", eff(l) ?? "-",
    daysBetween(l.cust_date, eff(l)) ?? "-", sentAt.get(l.doc_no) ?? "-", daysBetween(r.today, eff(l)) ?? "-"];
  const dateHead = "cust date\tamended\tline override\teff date\teff-cust days\tfirst WA sent\tdays to eff";

  notice(`CONTACTED HOLD AUDIT — company 1, today ${r.today} MYT: ${open.length} open lines, ${r.contactedDocs.length} contacted orders, ${open.filter((l) => contacted.has(l.doc_no)).length} contacted lines`);
  const statusCount = new Map();
  for (const l of open) statusCount.set(l.msg_status || "(blank)", (statusCount.get(l.msg_status || "(blank)") ?? 0) + 1);
  console.log("\nLINES BY DELIVERY STATUS\tstatus\tcontacted\tlines");
  for (const [s, n] of [...statusCount].sort((a, b) => b[1] - a[1])) console.log(["", s, s !== "(blank)" && !NOT_YET_CONTACTED.includes(s), n].join("\t"));

  const a = open.filter((l) => contacted.has(l.doc_no) && l.stock_status !== "READY" && holdersByBucket.has(l.bucket));
  notice(`A. contacted lines NOT READY while an uncontacted line of the same item+variant+warehouse holds stock: ${a.length}`);
  console.log(`\nA\tSO\titem\twarehouse\tneed\tstock\theld\tmsg status\t${dateHead}\tuncontacted holders (SO:held:eff date)`);
  for (const l of a) {
    const hs = holdersByBucket.get(l.bucket).map((h) => `${h.doc_no}:${h.held}:${eff(h) ?? "-"}`).join(", ");
    console.log(["", l.doc_no, l.item_code, l.wh ?? "-", l.need, l.stock_status, l.held, l.msg_status, ...dates(l), hs].join("\t"));
  }

  if (r.flipErr) console.log(`\nB skipped: audit read failed: ${r.flipErr}`);
  const flipDocs = [...new Set(r.flips.map((f) => f.doc_no))];
  notice(`B. contacted orders the auto-allocator moved a line to PENDING / PARTIAL in the last 14 days: ${flipDocs.length}`);
  console.log("\nB\tSO\tflip at (MYT)\tchange");
  for (const f of r.flips) console.log(["", f.doc_no, f.at.slice(0, 16), f.changes.replace(/\s+/g, " ").slice(0, 120)].join("\t"));
  console.log(`\nB LINES NOT READY NOW\tSO\titem\twarehouse\tneed\tstock\theld\tmsg status\t${dateHead}\tuncontacted holder in bucket`);
  for (const l of open.filter((x) => flipDocs.includes(x.doc_no) && x.stock_status !== "READY")) {
    console.log(["", l.doc_no, l.item_code, l.wh ?? "-", l.need, l.stock_status, l.held, l.msg_status, ...dates(l), holdersByBucket.has(l.bucket) ? "yes" : "no"].join("\t"));
  }

  const listed = new Set([...a.map((l) => l.doc_no), ...flipDocs]);
  console.log("\nDELIVERY DATE CHANGES ON LISTED ORDERS\tSO\tat (MYT)\tchange");
  for (const m of r.amends.filter((x) => listed.has(x.doc_no))) console.log(["", m.doc_no, m.at.slice(0, 16), m.changes.replace(/\s+/g, " ").slice(0, 160)].join("\t"));

  const post7 = open.filter((l) => contacted.has(l.doc_no) && (daysBetween(l.cust_date, eff(l)) ?? 0) > 7);
  notice(`contacted lines whose effective date is more than 7 days after the order's customer date: ${post7.length} (would be released under that reading of "postponed over 7 days")`);
} catch (e) {
  console.error(`READ FAILED: ${e.message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
