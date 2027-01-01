#!/usr/bin/env node
// READ-ONLY sentinel for delivery lines that have lost their Sales-Order link.
//
// WHAT IT WATCHES. `delivery_order_items.so_item_id` is the key MRP's
// delivered-netting and the CONFIRMED -> DELIVERED flip resolve on. On
// 2026-08-17 twenty-six live lines were found with it NULL under a DO whose
// header still named the order: the goods had shipped, the orders read
// CONFIRMED, and MRP was asking Procurement to buy them again. #2225 closed the
// write-side hole and #2355 gave both engines a second reading off the DO
// header, so the SYMPTOM is covered twice over.
//
// SO WHY AN ALARM AT ALL. Because the CAUSE was never found. Neither closed
// theory fits: the FK's ON DELETE SET NULL needs the SO line deleted, and those
// lines are all still present with their original created_at; #2225's
// client-omits-the-field needs a write path that does not set it, and
// 2990-DO-2608-008 came through POST /from-sos, which does, and flipped its SO
// to DELIVERED six seconds later — impossible without the links. A third
// mechanism blanked them and it is still live.
//
// THE THIRD MECHANISM NOW HAS A NAME — for the 2026-08-20 batch, not for the
// 2026-08-17 one. This alarm printed ten orphans across FOUR documents, whole
// documents at a time. The 2990 mirror receiver replaced each order's entire
// item set with a DELETE-then-INSERT on every inbound message, and the FK's
// ON DELETE SET NULL blanked every DO line naming those rows — the only known
// mechanism that can orphan a whole document at once. #2515 made the receiver
// import each order ONCE. Whether the same path explains the twenty-six of
// 2026-08-17 is UNKNOWN and is not claimed here.
//
// THE ALARM DOES NOT RETIRE WITH THE FIX. #2518 measured 2990's own outbox
// (run 32326411962): pending=0, stuck=0, newest delivery 2026-08-19T08:42:39Z.
// The queue is DRAINED, and a drained queue is a state, not a guarantee — any
// 2990-side change re-arms it, and while it is idle "the edit stuck" is equally
// true of a mirror that never fired. This sentinel is what tells the two apart.
//
// The fix makes that mechanism SILENT, and that is the exact reason this file
// exists. Before, corruption announced itself as a wrong MRP row somebody
// eventually complained about. Now the fallback absorbs it and nothing looks
// wrong — until an order shape the fallback cannot reach comes along. An
// invariant nobody measures is one that quietly stops holding.
//
// EXITS NON-ZERO on alarm so the scheduled workflow FAILS and the owner gets
// the standard failed-workflow email — the same alarm channel
// mirror-drift-sentinel.mjs uses, and the only notifier this repo has.
//
// IT DOES NOT GO GREEN WHEN IT CANNOT CHECK. mirror-drift-sentinel.mjs spent
// months printing SKIP and exiting 0 against credentials nobody had set, and a
// real stall sat under that green tick for days. DATABASE_URL is a secret this
// repo already has and already uses; its absence here is a misconfiguration,
// not a reason to report health, so it exits 1.
//
// Usage: node backend/scripts/do-link-orphan-sentinel.mjs
import "./lib/public-log-guard.mjs";
import postgres from "postgres";
// The SAME set the app reads (src/scm/shared/do-shipped-states.ts), through the
// .mjs mirror — hand-typing it here is how a sentinel and the code it watches
// come to disagree (check-do-integrity.mjs, 2026-08-20).
import { DO_NOT_DELIVERED_SQL_IN } from "./lib/do-shipped-states.mjs";
import { growthAlarm, knownLines } from "./lib/known-allowed.mjs";
import { NO_ORDER_SQL, NO_WAREHOUSE_SQL, ORPHAN_SQL, judgeNoOrder, judgeNoWarehouse, judgeOrphans } from "./lib/do-link-orphans.mjs";

/* BASELINE = from_mrp PO lines whose so_item_id is NULL and cannot be rebound
   by force (their source SO's lines are already claimed by a different PO).
   Two on 2026-08-19, both on 2990-PO-2606-016 — a human question, not a
   matching one. 39 such lines existed that day (35% of every from_mrp line in
   use) and NOTHING reported them; 37+3 were rebound 1:1 from each PO's own
   'From SOs:' note. Same ON DELETE SET NULL family as the DO side above — but
   the DO side at least announces itself through MRP re-ordering; the PO side
   has no tell: bound-mode readiness cannot tie received stock to its order,
   so the SO sits at PENDING while the goods sit on the shelf. Same rule as
   every baseline here: the count we have an ANSWER for, never a tolerance. */
const BASELINE_PO_UNBOUND = 2;

const url = process.env.SENTINEL_HOUZS_DB_URL || process.env.DATABASE_URL;
if (!url) {
  console.error("FAIL: no DATABASE_URL (or SENTINEL_HOUZS_DB_URL). This sentinel does not report health it did not measure.");
  process.exit(1);
}

const alarms = [];

function report(title, { fresh, known, grew }, describe) {
  const total = fresh.length + known.reduce((n, k) => n + k.count, 0);
  console.log(`${title}: ${total}, no rule explains ${fresh.length}`);
  for (const r of fresh) console.log(`    ${describe(r)}`);
  for (const line of knownLines(known)) console.log(line);
  for (const k of grew) for (const r of k.rows) console.log(`    grew: ${describe(r)}`);
}

const pg = postgres(url, { ssl: "require", prepare: false, max: 1 });

try {
  const orphans = judgeOrphans(await pg.unsafe(ORPHAN_SQL));
  const noOrder = judgeNoOrder(await pg.unsafe(NO_ORDER_SQL));
  const noWarehouse = judgeNoWarehouse(await pg.unsafe(NO_WAREHOUSE_SQL));

  /* 3. Did anything DELETE an SO line since the last run? Read from mig 0302's
        forensic table. Not an alarm on its own — deleting a line is a legal
        operation — but printed WITH the orphan count so the two can be
        correlated by eye in one place. If orphans rise and this stayed empty,
        the FK path is falsified and that theory can be retired. */
  /* 3b. PO->SO links lost on the purchase side. from_mrp marks lines raised
        FROM a Sales Order (both converters stamp it), so every one of these
        is a line that HAD a link and lost it. */
  const [{ poUnbound }] = await pg`
    SELECT COUNT(*)::int AS "poUnbound"
      FROM scm.purchase_order_items i
      JOIN scm.purchase_orders p ON p.id = i.purchase_order_id
     WHERE p.status::text NOT IN ('CANCELLED','DRAFT')
       AND i.from_mrp = true
       AND i.so_item_id IS NULL`;

  /* 4. A delivery order that COUNTS as delivered and holds NO line rows. Found
        2026-09-04: three 2990 documents (2607-016/018/019) carried line_count,
        money and OUT movements from 2026-07-23 while their 8 rows sat under
        header ids that no longer existed. syncSoDeliveredFromDo read them as
        "nothing delivered", released three delivered orders back to
        READY_TO_SHIP, and MRP planned sofas already in the customers' homes.
        Mig 20260904T0800 makes this state unreachable through SQL for every
        writer that respects triggers; this row is what says the lock held.
        Baseline ZERO, by definition — an empty shipped document is never an
        answer. */
  const [{ emptyLive }] = await pg`
    SELECT COUNT(*)::int AS "emptyLive"
      FROM scm.delivery_orders d
     WHERE upper(coalesce(d.status::text, '')) NOT IN ${pg.unsafe(DO_NOT_DELIVERED_SQL_IN)}
       AND NOT EXISTS (SELECT 1 FROM scm.delivery_order_items i WHERE i.delivery_order_id = d.id)`;
  const emptyLiveRows = await pg`
    SELECT d.do_number, d.so_doc_no, d.status::text AS status, d.line_count
      FROM scm.delivery_orders d
     WHERE upper(coalesce(d.status::text, '')) NOT IN ${pg.unsafe(DO_NOT_DELIVERED_SQL_IN)}
       AND NOT EXISTS (SELECT 1 FROM scm.delivery_order_items i WHERE i.delivery_order_id = d.id)
     ORDER BY d.do_number
     LIMIT 20`;

  /* 4b. The other half of the same defect: line rows whose delivery_order_id
         names NO header. The FK is ON DELETE CASCADE and validated, so these can
         only be written by a path that bypassed it — which is exactly what the
         2026-07-23 writer did. Eight existed until the 2026-09-04 re-parent. */
  const [{ headerless }] = await pg`
    SELECT COUNT(*)::int AS headerless
      FROM scm.delivery_order_items i
      LEFT JOIN scm.delivery_orders d ON d.id = i.delivery_order_id
     WHERE d.id IS NULL`;

  const recentDeletes = await pg`
    SELECT to_char(deleted_at, 'YYYY-MM-DD HH24:MI') AS at, doc_no, item_code,
           COALESCE(jwt_claims->>'email', jwt_claims->>'sub', db_user) AS who,
           application_name
      FROM scm.mfg_so_item_deletions
     WHERE deleted_at > now() - interval '25 hours'
     ORDER BY deleted_at DESC
     LIMIT 20`.catch(() => []); // table absent until 0302 deploys — not an alarm

  report("delivery lines that name a sales order but not its line", orphans,
    (r) => `${r.do_doc_no ?? "-"}  from ${r.so_doc_no ?? "-"}  ${r.item_code ?? "-"}  qty ${r.qty ?? "?"}`);
  report("delivery lines with no sales order at all, stock moved", noOrder,
    (r) => `${r.do_doc_no ?? "-"}  ${r.item_code ?? "-"}  qty ${r.qty ?? "?"}`);
  report("goods lines with no warehouse", noWarehouse,
    (r) => `${r.so_doc_no ?? "-"}  ${r.item_code ?? "-"}  qty ${r.qty ?? "?"}`);
  console.log(`SO-line deletes in the last 25h: ${recentDeletes.length}`);
  console.log(`from_mrp PO lines with no SO link: ${poUnbound} [baseline ${BASELINE_PO_UNBOUND}]`);
  console.log(`shipped delivery orders with NO line rows: ${emptyLive} [baseline 0]`);
  for (const r of emptyLiveRows) {
    console.log(`    ${r.do_number}  from ${r.so_doc_no ?? "-"}  status ${r.status ?? "-"}  line_count ${r.line_count ?? "?"}`);
  }
  console.log(`delivery line rows with no header: ${headerless} [baseline 0]`);
  for (const d of recentDeletes) {
    console.log(`  ${d.at}  ${d.doc_no ?? "-"}  ${d.item_code ?? "-"}  by ${d.who ?? "?"}  (${d.application_name ?? "-"})`);
  }

  if (orphans.fresh.length > 0) {
    alarms.push(
      `${orphans.fresh.length} delivery line(s) lost the link to their sales order line (listed above). ` +
      `Cross-check the SO-line deletes printed above: if none match, the ON DELETE SET NULL FK is NOT the cause.`,
    );
  }
  if (poUnbound > BASELINE_PO_UNBOUND) {
    alarms.push(
      `${poUnbound - BASELINE_PO_UNBOUND} NEW unbound from_mrp PO line(s) (${poUnbound} total vs baseline ${BASELINE_PO_UNBOUND}). ` +
      `Each was raised FROM a Sales Order and lost its so_item_id — bound-mode readiness cannot tie its received ` +
      `stock to the order, so the SO sits at PENDING while the goods sit on the shelf. ` +
      `Repair: the repair-do-so-item-links.mjs pattern, source SO from the PO's own note.`,
    );
  }
  if (noWarehouse.fresh.length > 0) {
    alarms.push(
      `${noWarehouse.fresh.length} goods line(s) have no warehouse and no reviewed case covers them (listed above). ` +
      `If their order gives no warehouse either, they can never be allocated stock. Grep the Worker log for [null-warehouse]: it names the write path, the document and the item.`,
    );
  }
  if (noOrder.fresh.length > 0) {
    alarms.push(
      `${noOrder.fresh.length} delivery line(s) carry neither a per-line SO link nor a so_doc_no on the header, ` +
      `and stock moved against them (listed above). Neither coverage reading can see these, so MRP is wrong about them right now.`,
    );
  }
  for (const k of [...orphans.grew, ...noOrder.grew, ...noWarehouse.grew]) alarms.push(growthAlarm(k));
  if (emptyLive > 0) {
    alarms.push(
      `${emptyLive} shipped delivery order(s) hold NO line rows (listed above). Each is broken delivery evidence: ` +
      `the delivery sync now HOLDS its SO at DELIVERED instead of releasing it, but MRP and every DO reader still ` +
      `see an empty document. Find the rows (delivery_order_items whose so_item_id belongs to that SO) and ` +
      `re-parent them, as on 2026-09-04. Mig 20260904T0800 should have refused this — check the trigger is present.`,
    );
  }
  if (headerless > 0) {
    alarms.push(
      `${headerless} delivery line row(s) name a delivery_order_id that has no header. The FK is ON DELETE CASCADE, ` +
      `so a writer bypassed it. Re-parent them to the live document for their SO (2026-09-04 repair) and name the writer.`,
    );
  }
} finally {
  await pg.end({ timeout: 5 });
}

if (alarms.length > 0) {
  console.error("\nALARM:");
  for (const a of alarms) console.error(`  - ${a}`);
  process.exit(1);
}
console.log("\nOK — no new orphaned delivery lines.");
