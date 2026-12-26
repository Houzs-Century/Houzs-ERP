#!/usr/bin/env node
// Complete the ERP's own document chain: turn the goods receipts and delivery
// orders CARRIED OVER from AutoCount into the purchase invoices and sales
// invoices AutoCount already raised from them.
//
// Owner 2026-08-11: "那些 GR 已经 convert 成 purchase invoice 了，所以你应该要转成
// purchase invoice，DO 也应该要转成 sales invoice 吧？跟着它的链路，它的
// documentation relationship map 去完善调到完." Narrowed twice — "我说的是我们ERP
// 的DO to Invoice / 我们ERP的GR to PI" and "而不是全部" — so this converts OUR
// documents. It does NOT import AutoCount's 4,789 purchase-invoice / 9,245
// sales-invoice history; the owner ruled that out ("这个不要").
//
// RE-RUN: inert. Every source already carrying an invoice is reported as "already
// exists" and skipped, so a second run creates nothing and the plan comes back
// empty. It is the safe way to confirm the first run landed.
//
// WHY THIS SCRIPT AND NOT THE CONVERT ROUTE. POST /from-grn and POST /from-dos
// exist and work, and both now REFUSE a migrated source on purpose
// (routes/purchase-invoices.ts, routes/sales-invoices.ts). Three things go wrong
// if a migrated document goes through them: the invoice is numbered
// PI-YYMM-NNNN instead of HC-<AutoCount's number>, breaking the owner's standing
// rule that everything carried over keeps AutoCount's numbering; it posts a
// journal entry for money AutoCount already booked; and it enqueues an
// AutoCount write-back that duplicates the invoice in the live account book.
// So migrated invoices are written here, following migration 0276's pattern —
// the invoice carries AutoCount's number, is flagged migrated_no_stock, posts no
// GL and is never enqueued — and the DECISIONS come from the same
// src/scm/lib/migrated-chain.ts the routes import, so the two cannot drift.
//
// NO STOCK IN EITHER DIRECTION. An invoice never moves inventory in this ERP
// (PI is AP-only, SI is AR-only), so nothing here can double-count stock. What
// it must not double-count is MONEY, and that is what migrated_no_stock stops.
//
// THE PURCHASE INVOICE'S LINES ARE THE ACCOUNT BOOK'S OWN. Owner 2026-09-09:
// 「total amount不需要 可是line amount一定一样」 — the invoice total need not
// equal AutoCount's, every LINE must. So each purchase-invoice line is COPIED
// out of PIDTL (item, quantity, unit price, amount) and tied to the goods-
// receipt line it bills; it is never computed from our receipt's own figures.
// Two measured shapes make our receipt's lines unable to satisfy that rule at
// all — the book SPLITS a receipt line across two invoices, and it rounds an
// amount-shaped discount differently on its receipt and its invoice — both
// quoted with their document numbers in scripts/lib/ac-pi-book-lines.mjs.
// The SALES half is unchanged and still writes the delivery order's own lines.
//
// DRY-RUN by default; APPLY=1 writes. The dry-run prints exactly the lines APPLY
// would write, one per document. Idempotent: an AutoCount invoice already
// mirrored is skipped, so a second run creates nothing.
//
// Run it with tsx so the shared rules import directly:
//   npx tsx scripts/create-migrated-invoices.mjs
import "./lib/public-log-guard.mjs";
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { planMigratedInvoices } from "../src/scm/lib/migrated-chain.ts";
import { loadMigratedGrnSources } from "./lib/migrated-grn-source.mjs";
import { assignBookInvoiceLines, discountForBookAmount } from "./lib/ac-pi-book-lines.mjs";
import { currencyVerdict, decodeSnapshot } from "./lib/ac-scope.mjs";
import { detail } from "./lib/public-log-rows.mjs";

const DST = process.env.DATABASE_URL;
if (!DST) { console.error("need DATABASE_URL"); process.exit(2); }
const APPLY = process.env.APPLY === "1";
/* This CREATES posted invoices. An invoice cannot be deleted, only cancelled,
   and reverting the commit does not take it back out of the ledger — so APPLY
   alone is not the gate; the phrase is. */
const CONFIRM_PHRASE = "I HAVE REVIEWED THE DRY-RUN";
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`APPLY=1 requires CONFIRM="${CONFIRM_PHRASE}" — refusing to write.`);
  process.exit(2);
}
/* Invoice numbers this run actually created, for the fresh-connection check. */
const created = [];
const KIND = (process.env.KIND || "both").toLowerCase();
/* Do not require the invoice to add up to the book's invoice TOTAL. Owner
   decision 2026-09-09: 「total amount不需要 可是line amount一定一样」. It is
   needed on the purchase side because one AutoCount invoice routinely bills
   several receipts, of which the cutover carried the outstanding part of one —
   so the totals differ for a reason that is the book's grouping and not our
   money. Opt-in per run, never the default: on the sales side the total is
   still the only cross-check there is. */
const ALLOW_TOTAL_MISMATCH = process.env.ALLOW_TOTAL_MISMATCH === "1";
const here = path.dirname(fileURLToPath(import.meta.url));
const log = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const sql = postgres(DST, { ssl: "require", prepare: false, max: 1 });
const CO = 1;
const SYS_USER = "00000000-0000-4000-8000-000000000001";
const gz = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(here, "data", f))).toString("utf8").replace(/^﻿/, ""));
const rm = (sen) => `RM ${(sen / 100).toFixed(2)}`;
const n = (x) => Number(x || 0);

/* The AutoCount relationship map: which purchase invoice was raised from which
   receipt, which sales invoice from which delivery, and what each was worth.
   Exported read-only from live AED_HOUZS (PIDTL/PI + IVDTL/IV) — see
   docs/autocount-cutover-ledger.md. It is committed rather than queried because
   AutoCount is reachable only over the owner's ZeroTier link, which CI is not
   on, and because a check that reads a moving target cannot be re-run to
   reproduce a past verdict. */
const REFS = gz("ac-invoice-refs.json.gz");

/* The map's VALUES move in the book daily — new invoices are raised, so a
   stale map both misses invoices (no_autocount_invoice inflates) and compares
   totals against superseded numbers. On 2026-08-28 this file's mtime said that
   day while _exportedAt said 2026-08-11, and the dry-run confidently planned
   from a 17-day-old world (same trap as docs/bugs/0560). The date was printed
   but nothing enforced it; a printed date nobody reads is not a guard.

   CHECKED ONLY WHEN THE HALF THAT READS IT RUNS. Since 2026-09-09 the PURCHASE
   half reads its invoices, its lines, its dates and its cancellations out of
   ac-reconcile-truth.json.gz instead (see readBook below), so refusing a
   KIND=pi run because a file it never opens is three days old would be a gate
   protecting nothing. The SALES half still reads this map for everything, and
   is still refused. */
const MAX_SNAPSHOT_AGE_DAYS = 2;
function requireFreshRefs() {
  const ageDays = (Date.now() - new Date(REFS._exportedAt).getTime()) / 86400000;
  if (!(ageDays <= MAX_SNAPSHOT_AGE_DAYS)) {
    console.error(`REFUSED: ac-invoice-refs.json.gz was exported ${REFS._exportedAt} (${ageDays.toFixed(1)} days ago).`);
    console.error("Invoices raised since are invisible to it and its totals are superseded. Re-export the map first: AC_CRED_FILE=<path> python backend/scripts/export-ac-invoice-refs.py");
    process.exit(2);
  }
}

/* AutoCount stores money as a decimal; the ERP stores sen. Round once, here, so
   the comparison against our integer sen is exact rather than float-fuzzy. */
const acTotals = {};
for (const [doc, m] of Object.entries({ ...REFS.piMeta, ...REFS.ivMeta })) {
  acTotals[doc] = Math.round(Number(m.netTotal) * 100);
}
/* Set by run("PI") from readBook, so writePi can date the invoice from the
   same snapshot its lines came from. Null on a KIND=si run, where it is unused. */
let bookPiHeaders = null;
const cancelled = new Set(
  Object.entries({ ...REFS.piMeta, ...REFS.ivMeta }).filter(([, m]) => m.cancelled).map(([d]) => d));
const liveInvoices = (list) => (list ?? []).filter((x) => !cancelled.has(x));
const deadInvoices = (list) => (list ?? []).filter((x) => cancelled.has(x));

/* ── THE BOOK'S OWN PURCHASE-INVOICE LINES ────────────────────────
   Owner 2026-09-09: 「total amount不需要 可是line amount一定一样」 — every LINE
   of the invoice we write must equal AutoCount's. The receipt's lines cannot
   satisfy that (the book SPLITS a receipt line across two invoices, and it
   rounds an amount-shaped discount differently on its own two documents; both
   measured, both quoted in lib/ac-pi-book-lines.mjs), so the purchase invoice
   is now built out of PIDTL and nothing else.

   ONE SNAPSHOT, ONE VINTAGE. Everything the purchase half needs — which
   invoice, which lines, what each line was worth, the invoice's date, whether
   AutoCount cancelled it — comes from this single file. ac-invoice-refs was
   exported on a different day, and reading the relationship from one file and
   the lines from another is how a plan comes to describe two different worlds.

   THE PAIRING IS DONE BOOK-AGAINST-BOOK, and that is the whole reason it can be
   done on item code and quantity at all. Our receipt row's item code is the
   HOUZS code and the book's is the SUPPLIER's model — `CASUAL-(K)` here is
   `NB-KHJ57(SS)` there — so matching our rows to the book's lines by code is
   not merely unreliable, it matches nothing (dry run 34364714219: 2 of 657
   lines). Both sides of the pairing below are the BOOK's own, where the code is
   one vocabulary; our row reaches the book through `grn_items.linked_ac_dtlkey`,
   the key `backfill-ac-downstream-line-keys.mjs` stamps. */
function readBook() {
  const snap = gz("ac-reconcile-truth.json.gz");
  const ageDays = (Date.now() - Date.parse(snap.exported_at)) / 86400000;
  if (!(ageDays <= MAX_SNAPSHOT_AGE_DAYS)) {
    console.error(`REFUSED: ac-reconcile-truth.json.gz was exported ${snap.exported_at} (${ageDays.toFixed(1)} days ago, limit ${MAX_SNAPSHOT_AGE_DAYS}).`);
    console.error("An invoice raised since is invisible to it and its line amounts may be superseded. Re-export it first (export-ac-reconcile-truth.mjs).");
    process.exit(2);
  }
  log(`book snapshot: exported ${snap.exported_at} (${ageDays.toFixed(2)} days old)`);
  const book = decodeSnapshot(snap);

  /* A FOREIGN-CURRENCY INVOICE IS REFUSED, NOT CONVERTED. The book states a
     line twice — LocalSubTotal in MYR and SubTotal in the document's own
     currency — while the ERP's migrated purchase order was written with a
     hard-coded MYR (import-ac-outstanding-po.mjs). Writing the document
     figure under an MYR header, or the MYR figure beside the document's unit
     price, both book an exchange rate as though it were a discount: that is
     docs/bugs/0665, RM 13,068.55 on one live purchase order. 20 of the book's
     5,283 purchase invoices are foreign and none of them is in scope today, so
     this costs nothing and closes the hole for the day one is. */
  const skipped = { cancelled: 0, foreign: 0 };
  const headers = new Map();
  for (const [docNo, h] of book.PI.headers) {
    if (h.cancelled) { skipped.cancelled++; continue; }
    const cur = currencyVerdict(h);
    if (cur.kind !== "local") { skipped.foreign++; continue; }
    headers.set(docNo, h);
  }

  /* Invoice lines, bucketed by the goods receipt each was raised from. PIDTL
     names a receipt on most lines and a purchase ORDER on the rest; only a
     receipt line can be tied to one of ours, so an order-sourced line is left
     out and counted, never guessed into the receipt that happens to sit under
     that order (the same refusal lib/ac-pi-gr-line-match.mjs makes). */
  const piByGr = new Map();
  let piLines = 0;
  for (const [docNo, lines] of book.PI.lines) {
    if (!headers.has(docNo)) continue;
    for (const l of lines) {
      if (l.fromDocType !== "GR" || !l.fromDocNo) continue;
      const gr = String(l.fromDocNo).trim();
      if (!piByGr.has(gr)) piByGr.set(gr, []);
      piByGr.get(gr).push({
        docNo: l.docNo, dtlKey: String(l.dtlKey), seq: l.seq, itemKey: l.itemKey,
        qty: n(l.qty), unitPriceSen: n(l.unitPriceSen),
        /* MYR at rate 1 by the gate above, so the document figure and the local
           one are the same number; `docSubTotal` is null on a snapshot cut
           before 2026-09-07 and the local column is then the only one there. */
        amountSen: n(l.docSubTotalSen ?? l.subTotalSen),
      });
      piLines++;
    }
  }

  /* THE BOOK'S RECEIPT LINE -> THE BOOK'S INVOICE LINE(S) THAT BILL IT.
     Both sides are AutoCount's, so item code and quantity mean the same thing
     on both, and the pairing refuses rather than guesses (see
     lib/ac-pi-book-lines.mjs). A receipt line can answer SEVERAL invoice lines:
     that is the split GR-003813 shows. */
  const grToPi = new Map();
  const stats = { grLines: 0, paired: 0, unbilledBookLines: 0, surplusPiLines: 0 };
  for (const [grDocNo, piLinesForGr] of piByGr) {
    const grLines = book.GR.lines.get(grDocNo) ?? [];
    stats.grLines += grLines.length;
    const { assigned, unbilled, surplus } = assignBookInvoiceLines({
      /* The price and the amount travel with the receipt line so the pairing
         can use them. Both sides here are the BOOK's own figures, which is the
         one comparison ac-forced-line-pairing.mjs says is trustworthy. */
      ourLines: grLines.map((l) => ({
        lineId: String(l.dtlKey), itemCode: l.itemKey, qty: n(l.qty),
        unitPriceSen: n(l.unitPriceSen), amountSen: n(l.docSubTotalSen ?? l.subTotalSen),
      })),
      bookLines: piLinesForGr,
    });
    for (const a of assigned) {
      if (!grToPi.has(a.lineId)) grToPi.set(a.lineId, []);
      grToPi.get(a.lineId).push(a.book);
      stats.paired++;
    }
    stats.unbilledBookLines += unbilled.length;
    stats.surplusPiLines += surplus.length;
  }

  log(`book purchase invoices: ${headers.size} usable, ${skipped.cancelled} cancelled, ${skipped.foreign} foreign (refused); `
    + `${piLines} invoice line(s) raised from a goods receipt, across ${piByGr.size} receipt(s)`);
  log(`book receipt lines on those receipts: ${stats.grLines}; ${stats.paired} paired to an invoice line, `
    + `${stats.unbilledBookLines} the book never invoiced, ${stats.surplusPiLines} invoice line(s) that pair to no receipt line`);
  return { headers, grToPi };
}

/* ── Sources ──────────────────────────────────────────────────────────────── */

async function loadGrnSources() {
  return loadMigratedGrnSources(sql, {
    companyId: CO, grToPi: REFS.grToPi, isCancelled: (x) => cancelled.has(x),
  });
}

/* -- OUR RECEIPT LINES -> THE BOOK'S INVOICE LINES ------------------------
   Takes the migrated goods receipts as they come out of the database and hands
   the planner back documents whose LINES are the account book's own purchase
   invoice lines, one sub-document per AutoCount invoice.

   THE ONLY TIE BETWEEN OUR ROW AND THE BOOK'S LINE IS THE STAMPED KEY.
   `grn_items.linked_ac_dtlkey` is the book's own GRDTL.DtlKey, written by
   backfill-ac-downstream-line-keys.mjs (run 34355496796, APPLY, 2026-09-09:
   576 of 812 company-1 receipt rows carry one). Item code cannot stand in for
   it -- ours is the Houzs code and the book's the supplier's model, so
   `CASUAL-(K)` here is `NB-KHJ57(SS)` there, and matching on it produced 2 of
   657 lines on dry run 34364714219. Position is refused everywhere in this repo
   for the reason docs/bugs/0690 records. A row with NO key is REPORTED, never
   guessed: the remedy is to run that backfill, not to loosen this.

   ONE BOOK LINE IS ONE INVOICE LINE, EVEN WHEN WE HOLD SEVERAL ROWS FOR IT.
   A sofa is one line in the book and one row per compartment here, and the
   backfill gives every compartment the SAME key by design. The invoice
   therefore gets ONE line, and `grn_item_id` is left NULL on it rather than
   pointed at whichever compartment sorts first -- the line's identity is
   carried by `linked_ac_dtlkey`, which is the book's own and is not a choice.

   WHY ONE SUB-DOCUMENT PER INVOICE. The book decides which invoice billed which
   line, and it does not always put one receipt on one invoice: GR-003813's
   `2 x 850` is billed 1 on PI-006011 and 1 on PI-006012. The old code could not
   express that at all and refused the whole receipt as
   `ambiguous_autocount_invoices`. There is no line KEY on PIDTL, but the line
   itself says which invoice it is on, so the split is read rather than guessed.

   THE PLANNER IS UNTOUCHED. Its five rules still decide eligibility; it simply
   receives documents that already carry the book's lines and name exactly one
   invoice each, so `acs.length > 1` can no longer arise here. */
function splitGrnSourcesByBookLines(sources, book) {
  const out = [];
  const preBlocked = [];
  const stats = {
    receipts: 0, ourLines: 0, ourLinesNoKey: 0, keys: 0, keysBilled: 0,
    invoiceLines: 0, foldedRows: 0, unlinkedInvoiceLines: 0,
    splitKeys: 0, splitAcrossInvoices: 0, nonReconciling: 0,
    receiptsBookBillsNothingOf: 0, receiptsWithNoKeyAtAll: 0,
  };
  const noKeyExamples = [];
  const unbilledExamples = [];
  const splitExamples = [];
  /* A book invoice line is billed ONCE across the whole run. Two of our
     receipts can carry the same stamped key only if the backfill made a
     mistake, but billing something twice is the expensive direction, so it is
     made impossible here rather than assumed away. */
  const usedPiLines = new Set();

  for (const s of [...sources].sort((a, b) => a.docNo.localeCompare(b.docNo))) {
    const invoiceable = s.lines.filter((l) => l.qty > 0);
    /* Not ours to answer: no AutoCount receipt to read the book against, or
       nothing left to invoice. Passed through so the planner names it with the
       reason it always has. */
    if (!s.acDocNo || invoiceable.length === 0) { out.push(s); continue; }
    stats.receipts++;
    stats.ourLines += invoiceable.length;

    /* Group OUR rows by the book line they are, so a sofa's compartments ask
       the book once and receive one invoice line between them. */
    const byKey = new Map();
    for (const l of invoiceable) {
      if (!l.acLineKey) {
        stats.ourLinesNoKey++;
        if (noKeyExamples.length < 15) noKeyExamples.push(`${s.docNo} (AutoCount ${s.acDocNo}) ${l.itemCode} x${l.qty}`);
        continue;
      }
      if (!byKey.has(l.acLineKey)) byKey.set(l.acLineKey, []);
      byKey.get(l.acLineKey).push(l);
    }
    /* Deterministic order inside a fold, so the row the invoice line POINTS at
       is the same on every run and in every report. */
    for (const rows of byKey.values()) {
      rows.sort((a, b) => String(a._row.id).localeCompare(String(b._row.id)));
    }
    if (byKey.size === 0) {
      stats.receiptsWithNoKeyAtAll++;
      preBlocked.push({
        docNo: s.docNo, acDocNo: s.acDocNo, acInvoiceNos: s.acInvoiceNos,
        reason: "no_book_line_key_on_our_receipt",
        lineCount: invoiceable.length, unpricedLines: 0,
      });
      continue;
    }
    stats.keys += byKey.size;

    const byInvoice = new Map();
    for (const [key, rows] of byKey) {
      const piLines = (book.grToPi.get(key) ?? []).filter((b) => !usedPiLines.has(b.dtlKey));
      if (piLines.length === 0) {
        if (unbilledExamples.length < 15) {
          unbilledExamples.push(`${s.docNo} (AutoCount ${s.acDocNo}) ${rows[0].itemCode} x${rows[0].qty} `
            + `- the book's purchase invoices bill nothing against its receipt line ${key}`);
        }
        continue;
      }
      stats.keysBilled++;
      if (rows.length > 1) stats.foldedRows += rows.length - 1;
      if (piLines.length > 1) {
        stats.splitKeys++;
        if (new Set(piLines.map((b) => b.docNo)).size > 1) {
          stats.splitAcrossInvoices++;
          if (splitExamples.length < 10) {
            splitExamples.push(`${s.docNo} ${rows[0].itemCode} x${rows[0].qty} -> `
              + piLines.map((b) => `${b.docNo} ${b.qty} @ ${rm(b.amountSen)}`).join(" + "));
          }
        }
      }
      piLines.forEach((b, i) => {
        usedPiLines.add(b.dtlKey);
        const d = discountForBookAmount({ qty: b.qty, unitPriceSen: b.unitPriceSen, amountSen: b.amountSen });
        if (!d.reconciles) stats.nonReconciling++;
        if (rows.length > 1) stats.unlinkedInvoiceLines++;
        stats.invoiceLines++;
        const line = {
          lineId: `${key}:${b.dtlKey}`,
          itemCode: rows[0].itemCode,
          qty: b.qty,
          unitPriceSen: b.unitPriceSen,
          discountSen: d.discountSen,
          /* Rule 3 of the planner (the same order line on two rows of one
             document) still has to catch a genuinely duplicated migrated row.
             Only the FIRST invoice line of a split carries the order-line key,
             because a split is one receipt line seen twice, not two of them. */
          sourceLineKey: i === 0 ? rows[0].sourceLineKey : null,
          /* The row the invoice line POINTS at, and whose item code, build and
             specials it snapshots. For a sofa that is the lowest-id compartment
             — a pointer to the receipt, NOT a claim that only that compartment
             was billed, which is why every one of them is consumed below.
             It must not be NULL: apply-sofa-compartment-corrections.mjs finds
             an invoice line by `l.grn_item_id = ANY(...)` to carry a corrected
             sofa code onto it, and a null there would make that carry silently
             miss the exact lines it exists for
             (tests/sofaCorrectionsCarryToInvoices.test.mjs pins the snapshot). */
          _row: rows[0]._row,
          /* Every one of our rows this book line stands for. One when the
             shapes agree; several for a sofa, whose compartments share the key. */
          _grnItemIds: rows.map((r) => r._row.id),
          _book: b,
          _bookAmountSen: b.amountSen,
          _bookReconciles: d.reconciles,
        };
        if (!byInvoice.has(b.docNo)) byInvoice.set(b.docNo, []);
        byInvoice.get(b.docNo).push(line);
      });
    }

    if (byInvoice.size === 0) {
      stats.receiptsBookBillsNothingOf++;
      preBlocked.push({
        docNo: s.docNo, acDocNo: s.acDocNo, acInvoiceNos: s.acInvoiceNos,
        reason: "book_invoice_bills_none_of_our_lines",
        lineCount: invoiceable.length, unpricedLines: 0,
      });
      continue;
    }

    const many = byInvoice.size > 1;
    for (const [acInvoiceNo, lines] of [...byInvoice.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      out.push({
        ...s,
        /* A receipt billed on two invoices becomes two documents, and the two
           must not collide in the converter's docNo-keyed indexes. The suffix
           is stripped again for display. */
        docNo: many ? `${s.docNo}#${acInvoiceNo}` : s.docNo,
        acInvoiceNos: [acInvoiceNo],
        acCancelledInvoiceNos: [],
        lines: lines.sort((a, b) => (a._book.seq ?? 0) - (b._book.seq ?? 0)),
      });
    }
  }
  return { sources: out, preBlocked, stats, noKeyExamples, unbilledExamples, splitExamples };
}

async function loadDoSources() {
  const rows = await sql`
    SELECT d.id, d.do_number, d.linked_ac_docno, d.debtor_code, d.debtor_name, d.currency,
           d.so_doc_no, d.delivered_at, d.do_date, d.salesperson_id, d.venue, d.venue_id,
           d.customer_so_no, d.po_doc_no, d.sales_location, d.ref, d.note
    FROM scm.delivery_orders d
    WHERE d.company_id = ${CO} AND d.migrated_no_stock = true
    ORDER BY d.do_number`;
  /* s.unit_price_sen is the RECOVERY source for a price the cutover dropped.
     create-migrated-documents.mjs inserts a delivery-order line with seven
     columns and unit_price_sen is not one of them, so all 59 migrated DO lines
     read RM 0.00 — a stored zero, not a null, so nothing downstream can tell it
     from a genuinely free line. Every one of those lines does carry so_item_id,
     and the DO line price is by definition a snapshot of that order line's
     price, so reading it back is restoring the snapshot the migration failed to
     take, not inventing a number. It is also independently PROVEN per invoice:
     the total gate then has to agree with what AutoCount actually billed, and an
     invoice whose recovered prices are wrong fails that test rather than being
     written. Only the UNIT price is taken — never the order line's discount,
     which belongs to the order's full quantity and not to a partial delivery. */
  const items = await sql`
    SELECT i.id, i.delivery_order_id, i.item_code, i.item_group, i.description, i.description2,
           i.uom, i.qty, i.unit_price_sen, i.discount_sen, i.unit_cost_sen, i.so_item_id,
           i.variants, i.gap_inches, i.divan_height_inches, i.divan_price_sen,
           i.leg_height_inches, i.leg_price_sen, i.custom_specials, i.line_suffix,
           i.special_order_price_sen,
           s.unit_price_sen AS so_unit_price_sen
    FROM scm.delivery_order_items i
    JOIN scm.delivery_orders d ON d.id = i.delivery_order_id
    LEFT JOIN scm.mfg_sales_order_items s ON s.id = i.so_item_id
    WHERE d.company_id = ${CO} AND d.migrated_no_stock = true`;
  const byDoc = new Map();
  for (const it of items) {
    if (!byDoc.has(it.delivery_order_id)) byDoc.set(it.delivery_order_id, []);
    byDoc.get(it.delivery_order_id).push(it);
  }
  return rows.map((d) => {
    const raw = REFS.doToIv[d.linked_ac_docno] ?? [];
    const lines = (byDoc.get(d.id) ?? []).map((i) => {
      const recovered = n(i.unit_price_sen) === 0 && n(i.so_unit_price_sen) > 0;
      return {
        lineId: i.id,
        itemCode: i.item_code,
        qty: n(i.qty),
        unitPriceSen: recovered ? n(i.so_unit_price_sen) : n(i.unit_price_sen),
        discountSen: n(i.discount_sen),
        sourceLineKey: i.so_item_id,
        _row: i,
        _priceRecovered: recovered,
      };
    });
    return {
      docNo: d.do_number, acDocNo: d.linked_ac_docno,
      acInvoiceNos: liveInvoices(raw), acCancelledInvoiceNos: deadInvoices(raw),
      /* Rule 5 — same reason as the receipt side: writeSi takes debtor_code from
         whichever delivery sorts first, so a group that disagrees is refused. */
      partyKey: d.debtor_code ?? null,
      lines, _head: d,
    };
  });
}

/* ── Report ───────────────────────────────────────────────────────────────── */

/* What reading the book's lines actually produced, printed BEFORE the plan so a
   reader sees the input to it. Every number here is a count of rows this run
   just matched, not a figure copied out of a doc. */
function reportBookLines({ stats, noKeyExamples, unbilledExamples, splitExamples }) {
  log("");
  log("=== THE BOOK'S OWN INVOICE LINES (every line copied from PIDTL) ===");
  log(`receipts read against the book: ${stats.receipts}`);
  log(`  our receipt lines: ${stats.ourLines}`);
  log(`  carrying the book's line key, so they can be read against it: ${stats.ourLines - stats.ourLinesNoKey} `
    + `(${stats.keys} distinct book receipt line(s); the gap is sofa compartments, which share one)`);
  log(`  carrying NO book line key — not readable, and NOT guessed: ${stats.ourLinesNoKey}`);
  for (const e of noKeyExamples) detail(`     ${e}`);
  if (stats.ourLinesNoKey > noKeyExamples.length) log(`     ... and ${stats.ourLinesNoKey - noKeyExamples.length} more`);
  if (stats.ourLinesNoKey) {
    /* NOT "re-run the backfill". It has already been run to exhaustion —
       run 34355496796, APPLY, 2026-09-09 13:11Z, against this same book cut:
       "0 to stamp ... 576 already keyed; 73 NOT stamped". Telling anyone that
       running it again would recover these lines would be a remedy claim with
       no run behind it, and its own log refutes it. */
    log("     These are NOT waiting on the line-key backfill: it ran to exhaustion on this same book cut "
      + "(run 34355496796, APPLY) and reported 0 left to stamp. It REFUSED these — two lines of one item it "
      + "cannot tell apart, an uneven sofa fold, or an item the book has no matching line for. Recovering "
      + "them is an owner decision, not a re-run.");
  }
  log(`  book receipt lines of ours the book's invoices bill: ${stats.keysBilled} of ${stats.keys}`);
  for (const e of unbilledExamples) detail(`     ${e}`);
  log(`  INVOICE LINES this run would write, all copied from PIDTL: ${stats.invoiceLines}`);
  log(`  of those, ${stats.unlinkedInvoiceLines} stand for SEVERAL of our rows (a sofa build): the line points at `
    + `the lowest-id compartment and CONSUMES all of them, so the whole sofa leaves the outstanding picker. `
    + `${stats.foldedRows} extra row(s) fold that way.`);
  log(`  receipt lines the BOOK SPLIT into several invoice lines: ${stats.splitKeys}`
    + `, of which ${stats.splitAcrossInvoices} across MORE THAN ONE invoice`);
  for (const e of splitExamples) detail(`     ${e}`);
  log(`  receipts refused because NONE of our rows carries a book line key: ${stats.receiptsWithNoKeyAtAll}`);
  log(`  receipts refused because the book's invoices bill none of our lines: ${stats.receiptsBookBillsNothingOf}`);
  if (stats.nonReconciling) {
    log(`  WARNING: ${stats.nonReconciling} book line(s) bill MORE than quantity x unit price. `
      + "The book's amount is still what is written; the ERP has no surcharge column, so its discount reads 0.");
  }
}

/* `HC-GR-000201#PI-000832` is one receipt seen on one invoice, and the suffix
   exists only to keep the two apart in a docNo-keyed index. A reader wants the
   receipt. */
const showDoc = (d) => String(d).split("#")[0];

function report(kind, sources, plans, blocked, already, lineIndex, extraAcDocs) {
  const label = kind === "PI" ? "PURCHASE INVOICES (from migrated goods receipts)"
    : "SALES INVOICES (from migrated delivery orders)";
  log("");
  log(`=== ${label} ===`);
  log(`source documents: ${sources.length}`);

  const writes = plans.filter((p) => p.eligible && !already.has(p.acInvoiceNo));
  const done = plans.filter((p) => already.has(p.acInvoiceNo));

  /* ONE LINE PER PLANNED WRITE. This is the contract: whatever prints here is
     exactly what APPLY inserts, and nothing else is inserted. */
  log(`${APPLY ? "CREATING" : "WOULD CREATE"}: ${writes.length}`);
  for (const p of writes) {
    const recovered = p.sourceDocNos
      .flatMap((d) => lineIndex.get(d) ?? []).filter((l) => l._priceRecovered).length;
    /* A zero-value invoice is called out rather than left to look like a bug:
       AutoCount really did bill RM 0.00 on it, and the gate passed BECAUSE both
       sides agree, not because both are missing. */
    const folded = [...new Set(p.sourceDocNos.flatMap((d) => extraAcDocs?.get(d) ?? []))];
    const notes = [
      p.valueSen === 0 ? "ZERO-VALUE — AutoCount billed RM 0.00 on this invoice too" : null,
      recovered ? `${recovered} line price(s) recovered from the sales order` : null,
      /* Said "— the total still reconciles" until 2026-09-09. On the purchase
         side that is no longer what makes the invoice right: the total is not
         required to match at all, and every LINE is the book's by construction.
         A sentence claiming a reconciliation nothing performed is worse than no
         sentence. */
      folded.length ? `folds AutoCount receipts ${folded.join(" + ")} into one ERP receipt` : null,
    ].filter(Boolean);
    detail(`  ${APPLY ? "CREATE" : "WOULD CREATE"} ${p.invoiceNumber}  (AutoCount ${p.acInvoiceNo})  `
      + `${rm(p.valueSen)}  ${p.lineCount} line(s), ${p.qty} unit(s)  from ${[...new Set(p.sourceDocNos.map(showDoc))].join(" + ")}`
      + (notes.length ? `  [${notes.join("; ")}]` : ""));
  }
  if (done.length) {
    log(`already mirrored, skipped (idempotent): ${done.length}`);
    for (const p of done.slice(0, 10)) detail(`  SKIP ${p.invoiceNumber} — already exists`);
  }

  const byReason = new Map();
  for (const b of blocked) { if (!byReason.has(b.reason)) byReason.set(b.reason, []); byReason.get(b.reason).push(b); }
  const refused = plans.filter((p) => !p.eligible);
  log(`refused: ${blocked.length} source document(s)`);
  for (const [reason, list] of [...byReason.entries()].sort((a, b) => b[1].length - a[1].length)) {
    log(`  ${reason}: ${list.length}`);
    for (const b of list.slice(0, reason === "total_disagrees_with_autocount" ? 25 : 8)) {
      const both = b.acValueSen === undefined ? ""
        : `  ours ${rm(b.valueSen)} vs AutoCount ${b.acValueSen < 0 ? "(no total)" : rm(b.acValueSen)}`;
      detail(`     ${showDoc(b.docNo)}${b.acDocNo ? ` (AutoCount ${b.acDocNo})` : ""}`
        + `${b.acInvoiceNos.length ? ` -> ${b.acInvoiceNos.join(", ")}` : ""}${both}`);
    }
    if (list.length > (reason === "total_disagrees_with_autocount" ? 25 : 8)) {
      log(`     ... and ${list.length - (reason === "total_disagrees_with_autocount" ? 25 : 8)} more`);
    }
  }

  /* THE TOTAL-MISMATCH BUCKET IS TWO DIFFERENT PROBLEMS AND MUST NOT READ AS
     ONE. A refusal where OUR side is RM 0.00 is a missing price, not a
     disagreement — the cutover carried the quantity and dropped the money (483
     of 496 migrated GRN lines have no price), and every one of those becomes
     writable the moment the AutoCount purchase-invoice price is stamped onto
     the receipt lines. A refusal where BOTH sides are priced and differ is a
     real disagreement and needs a human. Reported apart so nobody reads the
     first number as work that is stuck. */
  const mismatches = blocked.filter((b) => b.reason === "total_disagrees_with_autocount");
  const awaitingPrice = mismatches.filter((b) => (b.valueSen ?? 0) === 0);
  const genuinelyDiffer = mismatches.filter((b) => (b.valueSen ?? 0) !== 0);
  if (mismatches.length) {
    log(`  of the ${mismatches.length} total mismatches: ${awaitingPrice.length} are ours RM 0.00 `
      + `(a price the cutover dropped — writable once the AutoCount invoice price is stamped on the source lines), `
      + `${genuinelyDiffer.length} have both sides priced and genuinely differ (needs a human):`);
    for (const b of genuinelyDiffer.slice(0, 25)) {
      detail(`     DIFFERS ${showDoc(b.docNo)} -> ${b.acInvoiceNos.join(", ")}  ours ${rm(b.valueSen)} vs AutoCount ${rm(b.acValueSen)}`);
    }
    if (genuinelyDiffer.length > 25) log(`     ... and ${genuinelyDiffer.length - 25} more`);
  }

  /* Rule 4 of the brief, reported explicitly rather than left inside a bucket
     count: which of our documents AutoCount never invoiced.

     THE PURCHASE SIDE ANSWERS THIS FROM THE BOOK'S LINES NOW, so it is printed
     by the refusal grouping above as `book_invoice_bills_none_of_our_lines` and
     re-deriving it here from ac-invoice-refs would state it twice, from a file
     of another vintage, and the two would disagree. */
  if (kind === "PI") return { writes, refusedPlans: refused };
  const never = sources.filter((s) => s.acDocNo && liveInvoices(REFS[kind === "PI" ? "grToPi" : "doToIv"][s.acDocNo]).length === 0);
  log(`AutoCount never invoiced these ${never.length} document(s) — they get no invoice here:`);
  for (const s of never.slice(0, 60)) detail(`     ${s.docNo} (AutoCount ${s.acDocNo})`);
  if (never.length > 60) log(`     ... and ${never.length - 60} more`);

  return { writes, refusedPlans: refused };
}

/* ── Writers ──────────────────────────────────────────────────────────────── */

/**
 * Which AutoCount invoices this ERP has already mirrored — the idempotency read.
 *
 * Migration 0294 adds the two columns. Before it is applied there are no mirrors
 * by definition, and a DRY-RUN must still be runnable then (that is the whole
 * point of reviewing the plan before the migration ships). The absence is
 * DETECTED and ANNOUNCED rather than caught and swallowed: a query that failed
 * for some other reason must not read as "nothing exists yet", because that is
 * the difference between skipping a duplicate and creating one.
 */
async function existingMirrors(table) {
  const [{ present }] = await sql`
    SELECT COUNT(*)::int AS present FROM information_schema.columns
    WHERE table_schema = 'scm' AND table_name = ${table} AND column_name = 'migrated_no_stock'`;
  if (!present) {
    log(`  NOTE: scm.${table}.migrated_no_stock does not exist yet (migration 0294 not applied), `
      + `so nothing has been mirrored and APPLY would refuse to run.`);
    return null;
  }
  const rows = await sql.unsafe(
    `SELECT linked_ac_docno FROM scm.${table} WHERE company_id = ${CO} AND migrated_no_stock = true`);
  return new Set(rows.map((r) => r.linked_ac_docno).filter(Boolean));
}

async function writePi(plan, lineIndex, headIndex) {
  /* The DATE comes from the same snapshot the lines came from; ac-invoice-refs
     is only the fallback for a run made before readBook existed. */
  const meta = REFS.piMeta[plan.acInvoiceNo] ?? {};
  const bookHead = bookPiHeaders?.get(plan.acInvoiceNo) ?? null;
  const lines = plan.sourceDocNos.flatMap((d) => lineIndex.get(d) ?? []);
  const head = headIndex.get(plan.sourceDocNos[0]);
  await sql.begin(async (tx) => {
    const [h] = await tx`
      INSERT INTO scm.purchase_invoices
        (invoice_number, invoice_date, supplier_id, purchase_order_id, grn_id, status,
         currency, exchange_rate, subtotal_sen, tax_sen, total_sen, paid_sen,
         company_id, created_by, notes, migrated_no_stock, linked_ac_docno)
      VALUES (${plan.invoiceNumber}, ${bookHead?.docDate || meta.date || head.received_at || new Date().toISOString().slice(0, 10)},
              ${head.supplier_id}, ${head.purchase_order_id}, ${head.id}, 'POSTED',
              ${head.currency || 'MYR'}, ${head.exchange_rate ?? 1},
              ${plan.valueSen}, 0, ${plan.valueSen}, 0,
              ${CO}, ${SYS_USER},
              ${`Carried over from AutoCount ${plan.acInvoiceNo}`}, true, ${plan.acInvoiceNo})
      RETURNING id`;
    const rows = lines.map((l) => ({
      purchase_invoice_id: h.id, grn_item_id: l._row.id, company_id: CO,
      material_kind: l._row.material_kind, item_code: l._row.item_code,
      material_name: l._row.material_name, item_group: l._row.item_group,
      description: l._row.description, description2: l._row.description2,
      /* QUANTITY, UNIT PRICE AND AMOUNT ARE THE BOOK'S, COPIED. The amount is
         written from PIDTL rather than recomputed, because AutoCount's own
         figure is not always quantity x unit price — an amount-shaped discount
         is rounded differently on its receipt and on its invoice, and the
         owner's rule is that the INVOICE line is what we must equal. The
         discount is derived to make the ERP's three columns agree with it. */
      uom: l._row.uom ?? 'UNIT', qty: l.qty, unit_price_sen: l.unitPriceSen,
      discount_sen: l.discountSen ?? 0,
      line_total_sen: l._bookAmountSen ?? Math.max(0, l.qty * l.unitPriceSen - (l.discountSen ?? 0)),
      /* The book's own line identity. Nothing derived it: it is PIDTL.DtlKey,
         which is what AcSyncService's /edit needs to name a line at all
         (migration 0280, lib/ac-forced-line-pairing.mjs). */
      linked_ac_dtlkey: l._book ? Number(l._book.dtlKey) : null,
      variants: l._row.variants, gap_inches: l._row.gap_inches,
      divan_height_inches: l._row.divan_height_inches, divan_price_sen: l._row.divan_price_sen ?? 0,
      leg_height_inches: l._row.leg_height_inches, leg_price_sen: l._row.leg_price_sen ?? 0,
      custom_specials: l._row.custom_specials, line_suffix: l._row.line_suffix,
      special_order_price_sen: l._row.special_order_price_sen ?? 0,
    }));
    await tx`INSERT INTO scm.purchase_invoice_items ${tx(rows)}`;
    /* Consume the receipt lines so they drop out of the outstanding picker —
       the same bookkeeping the route's recomputeGrnInvoiced does. EVERY row the
       book's line stands for is consumed, not just one: a sofa is invoiced as a
       whole, and leaving two of its three compartments outstanding is exactly
       the 「永远挂成一个 Outstanding」 the owner asked to end. */
    for (const l of lines) {
      for (const id of (l._grnItemIds ?? [l._row.id])) {
        await tx`UPDATE scm.grn_items SET invoiced_qty = COALESCE(invoiced_qty,0) + ${l.qty} WHERE id = ${id}`;
      }
    }
  });
}

async function writeSi(plan, lineIndex, headIndex) {
  const meta = REFS.ivMeta[plan.acInvoiceNo] ?? {};
  const lines = plan.sourceDocNos.flatMap((d) => lineIndex.get(d) ?? []);
  const head = headIndex.get(plan.sourceDocNos[0]);
  await sql.begin(async (tx) => {
    const [h] = await tx`
      INSERT INTO scm.sales_invoices
        (invoice_number, invoice_date, delivery_order_id, so_doc_no, debtor_code, debtor_name,
         status, currency, subtotal_sen, discount_sen, tax_sen, total_sen,
         local_total_sen, paid_sen, line_count, company_id, created_by, note,
         migrated_no_stock, linked_ac_docno)
      VALUES (${plan.invoiceNumber}, ${meta.date || head.do_date || new Date().toISOString().slice(0, 10)},
              ${head.id}, ${head.so_doc_no}, ${head.debtor_code}, ${head.debtor_name ?? head.debtor_code ?? '(unknown)'},
              'SENT', ${head.currency || 'MYR'}, ${plan.valueSen}, 0, 0, ${plan.valueSen},
              ${plan.valueSen}, 0, ${lines.length}, ${CO}, ${SYS_USER},
              ${`Carried over from AutoCount ${plan.acInvoiceNo}`}, true, ${plan.acInvoiceNo})
      RETURNING id`;
    const rows = lines.map((l, i) => ({
      sales_invoice_id: h.id, do_item_id: l._row.id, company_id: CO, line_no: i + 1,
      item_code: l._row.item_code, item_group: l._row.item_group,
      description: l._row.description, description2: l._row.description2,
      uom: l._row.uom ?? 'UNIT', qty: l.qty, unit_price_sen: l.unitPriceSen,
      discount_sen: l.discountSen ?? 0,
      line_total_sen: Math.max(0, l.qty * l.unitPriceSen - (l.discountSen ?? 0)),
      unit_cost_sen: n(l._row.unit_cost_sen),
      line_cost_sen: n(l._row.unit_cost_sen) * l.qty,
      variants: l._row.variants, gap_inches: l._row.gap_inches,
      divan_height_inches: l._row.divan_height_inches, divan_price_sen: l._row.divan_price_sen ?? 0,
      leg_height_inches: l._row.leg_height_inches, leg_price_sen: l._row.leg_price_sen ?? 0,
      custom_specials: l._row.custom_specials, line_suffix: l._row.line_suffix,
      special_order_price_sen: l._row.special_order_price_sen ?? 0,
    }));
    await tx`INSERT INTO scm.sales_invoice_items ${tx(rows)}`;
  });
}

/* ── Main ─────────────────────────────────────────────────────────────────── */

async function run(kind) {
  let sources = kind === "PI" ? await loadGrnSources() : await loadDoSources();
  let preBlocked = [];
  let bookTotals = null;
  if (kind === "PI") {
    const bookPi = readBook();
    log(`migrated goods receipts read from the ERP: ${sources.length}`);
    const split = splitGrnSourcesByBookLines(sources, bookPi);
    sources = split.sources;
    preBlocked = split.preBlocked;
    reportBookLines(split);
    /* The invoice total to compare against comes from the SAME snapshot the
       lines came from, not from ac-invoice-refs, which was exported on another
       day. `netTotal` is the book's LOCAL figure and every invoice that
       survived readBook is MYR at rate 1, so the two mean the same thing. */
    bookTotals = {};
    for (const [docNo, h] of bookPi.headers) bookTotals[docNo] = h.totalSen ?? -1;
    bookPiHeaders = bookPi.headers;
  }
  const already = await existingMirrors(kind === "PI" ? "purchase_invoices" : "sales_invoices");
  const lineIndex = new Map(sources.map((s) => [s.docNo, s.lines.filter((l) => l.qty > 0)]));
  const headIndex = new Map(sources.map((s) => [s.docNo, s._head]));
  /* THE TOTAL GATE, AND WHY IT CAN BE TURNED OFF FOR THE PURCHASE SIDE.
     By default an ERP invoice is written only when what we would bill equals
     what AutoCount billed. On the SALES side that equality is still the only
     cross-check there is, and it is also what independently proves a recovered
     price right (see the note on so_unit_price_sen above).

     The owner, 2026-09-09: 「我们现在有的 GR 基本上都是要 convert 成 invoice 的。
     我们有几张 GR 就要 convert 成几张 invoice。可是它的 invoice 不需要提取总价钱，
     你就拿 line item 就可以了」, sharpened to 「total amount不需要 可是line
     amount一定一样」 — every LINE must equal AutoCount's; only the invoice TOTAL
     need not. That is coherent: one AutoCount purchase invoice bills several
     receipts, of which the cutover carried the outstanding part of one, so the
     two totals differ for a reason that is the book's grouping and not our
     money.

     WHAT IS GIVEN UP, said plainly, and it is smaller than it was. The gate
     used to be the only proof that a price recovered off the order line was
     right. On the purchase side no price is recovered any more — every figure
     on the invoice is COPIED from PIDTL — so what the gate protected there is
     now guaranteed by construction. What is genuinely given up is the check
     that we hold the WHOLE of the book's invoice, which is exactly what the
     owner ruled we do not need. Still opt-in, per run, and printed. */
  const { plans, blocked: planBlocked } = planMigratedInvoices(
    sources, bookTotals ?? acTotals, { allowTotalMismatch: ALLOW_TOTAL_MISMATCH });
  const blocked = [...preBlocked, ...planBlocked];
  /* A null here means migration 0294 has not run. Planning and reporting are
     still meaningful (that is the review the dry-run exists for); WRITING is
     not, because the columns that mark a row migrated do not exist yet. */
  if (APPLY && already === null) {
    console.error("REFUSING TO APPLY: migration 0294 has not been applied — "
      + "scm.purchase_invoices/sales_invoices have no migrated_no_stock column, so an invoice "
      + "written now could not be marked as carried over and WOULD post to the GL.");
    process.exit(3);
  }
  /* docNo -> the AutoCount receipts this one ERP receipt folds BEYOND the one its
     number names, so the plan line can say so. */
  const extraAcDocs = new Map(sources.map((s) => [
    s.docNo, (s._acGrsAll ?? []).filter((x) => x !== s.acDocNo),
  ]));
  const { writes } = report(kind, sources, plans, blocked, already ?? new Set(), lineIndex, extraAcDocs);

  if (!APPLY) return writes.length;
  for (const p of writes) {
    if (kind === "PI") await writePi(p, lineIndex, headIndex);
    else await writeSi(p, lineIndex, headIndex);
    created.push({ kind, invoiceNumber: p.invoiceNumber });
    log(`  CREATED ${p.invoiceNumber}`);
  }
  return writes.length;
}

async function main() {
  if (ALLOW_TOTAL_MISMATCH) log("ALLOW_TOTAL_MISMATCH=1 — the invoice's TOTAL is not required to equal the book's. Every LINE still is, by construction on the purchase side.");
  const doPi = KIND === "pi" || KIND === "both";
  const doSi = KIND === "do" || KIND === "si" || KIND === "both";
  /* Only the SALES half reads ac-invoice-refs now, so only the sales half is
     refused when it is stale. */
  if (doSi) requireFreshRefs();
  log(`mode=${APPLY ? "APPLY" : "DRY-RUN"} kind=${KIND}  (AutoCount map exported ${REFS._exportedAt ?? "?"})`);
  let total = 0;
  if (doPi) total += await run("PI");
  if (doSi) total += await run("SI");
  log("");
  log(APPLY
    ? `APPLIED — ${total} invoice(s) created. No inventory movement and no journal entry was written in either mode.`
    : `DRY-RUN — ${total} invoice(s) would be created. Set APPLY=1 to write. `
      + `No inventory movement and no journal entry is written in either mode.`);
  await sql.end();

  /* Verify on a SECOND connection. A count would only repeat what the writer
     already believes; what has to be true of these rows is a SHAPE — each one
     is flagged migrated_no_stock, carries its AutoCount document number, and
     has NO journal entry against it. That last one is the whole promise of this
     script (AutoCount already booked the money), and it is the failure nobody
     would see afterwards. */
  if (!created.length) return;
  const check = postgres(DST, { ssl: "require", prepare: false, max: 1 });
  try {
    const bad = [];
    for (const [kind, table] of [["PI", "purchase_invoices"], ["SI", "sales_invoices"]]) {
      const mine = created.filter((x) => x.kind === kind).map((x) => x.invoiceNumber);
      if (!mine.length) continue;
      const back = await check.unsafe(
        `SELECT invoice_number, migrated_no_stock, linked_ac_docno, status
           FROM scm.${table} WHERE invoice_number = ANY($1::text[])`, [mine]);
      log(`VERIFY (fresh connection) scm.${table}: read back ${back.length}/${mine.length}`);
      const seen = new Map(back.map((r) => [r.invoice_number, r]));
      for (const n of mine) {
        const r = seen.get(n);
        if (!r) { bad.push(`${n}: not readable on a fresh connection`); continue; }
        if (r.migrated_no_stock !== true) bad.push(`${n}: migrated_no_stock=${r.migrated_no_stock}, expected true — this invoice would move stock`);
        if (!r.linked_ac_docno) bad.push(`${n}: linked_ac_docno is empty — the AutoCount document it stands for is unrecorded`);
      }
      /* NOT wrapped in a catch. If scm.journal_entries.source_doc_no is ever
         renamed this must go RED, not quietly stop asking: a verification that
         cannot run is not a verification. (post-si-revenue.ts:54 queries the
         same column, so the two move together.) */
      const je = await check.unsafe(
        `SELECT COUNT(*)::int AS n FROM scm.journal_entries
          WHERE source_doc_no = ANY($1::text[])`, [mine]);
      if (Number(je[0]?.n) > 0) bad.push(`${je[0].n} journal entr(ies) exist for invoices this run created — AutoCount already booked that money`);
    }
    if (bad.length) {
      for (const m of bad.slice(0, 20)) console.error(`VERIFY FAILED: ${m}`);
      process.exit(1);
    }
    log(`VERIFY OK - all ${created.length} created invoice(s) are migrated_no_stock, AutoCount-linked, and carry no journal entry.`);
  } finally {
    await check.end();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
