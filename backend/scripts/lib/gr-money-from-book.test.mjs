/* The cases are the REAL ones, taken from the committed account-book cut and
 * from the reconcile run that reported them, so a change to the rule fails
 * against a document somebody can go and look at rather than against a fixture
 * somebody invented.
 *
 * Run: npx vitest run --config vitest.light.config.mts scripts/lib/gr-money-from-book.test.mjs
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

import { planReceiptMoney } from "./gr-money-from-book.mjs";
import { decodeSnapshot } from "./ac-scope.mjs";

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
const snap = JSON.parse(
  zlib.gunzipSync(fs.readFileSync(path.join(DATA, "ac-reconcile-truth.json.gz"))).toString("utf8").replace(/^﻿/, ""),
);
const book = decodeSnapshot(snap);
const bookLine = (k) => book.GR.byDtlKey.get(k) ?? book.GR.byDtlKey.get(Number(k));

/** The book's own GRDTL rows of one receipt, as ERP lines that hold the WRONG
 *  money — `qty x UnitPrice` with the discount dropped, which is exactly what
 *  reshape-migrated-grns.mjs wrote. */
const erpAsImported = (acGr, fromDocNo) =>
  [...book.GR.byDtlKey.values()]
    .filter((l) => String(l.docNo).trim() === acGr && (!fromDocNo || String(l.fromDocNo ?? "").trim() === fromDocNo))
    .map((l, n) => ({
      id: `row-${n}`, itemCode: l.itemKey, acDtlKey: String(l.dtlKey),
      unitPriceSen: Math.round(Number(l.unitPriceSen || 0)),
      discountSen: 0,
      lineTotalSen: Math.round(Number(l.qty || 0) * Number(l.unitPriceSen || 0)),
    }));

const hdr = (acGr, totalSen, over = {}) => ({
  acGr, currency: "MYR", subtotalSen: totalSen, totalSen,
  migratedNoStock: true, movements: 0, ...over,
});

/* ── THE FIELD-NAME GUARD ───────────────────────────────────────────────────
   A field name that does not exist reads as undefined and arithmetic on it
   reads as ZERO everywhere, which once produced the confident sentence "18,890
   of 18,890 order lines have no price". The decoded snapshot exposes
   `unitPriceSen` / `subTotalSen`, NOT `unitPrice` / `subTotal`. If that ever
   changes, every assertion below would still pass with every figure at zero —
   so the names are asserted before any of them run. */
test("the decoded snapshot really exposes the money fields this module reads", () => {
  const l = bookLine("926907");
  assert.ok(l, "GR-005363 line 926907 is in the committed cut");
  assert.equal(typeof l.unitPriceSen, "number");
  assert.equal(typeof l.subTotalSen, "number");
  assert.ok(l.unitPriceSen > 0 && l.subTotalSen > 0, `both must be non-zero, got ${l.unitPriceSen}/${l.subTotalSen}`);
  assert.equal(l.subTotalSen, 78750, "the book prices this AKEMI mattress at RM 787.50 after its own 25%");
  assert.equal(l.unitPriceSen, 105000, "off a list price of RM 1,050.00");
});

/* ── THE THREE THE OWNER RULED ON ───────────────────────────────────────────
   Run 34300012504 reported all three as `document total`, each exactly the
   book x 4/3 — AutoCount took 25% off and we did not. 「autocount怎么写我们就
   怎么写」. */
for (const [acGr, bookSen, erpSen] of [
  ["GR-005363", 352500, 470000],
  ["GR-005367", 157500, 210000],
  ["GR-005368", 125850, 167800],
]) {
  test(`${acGr}: the book's own SubTotal is taken, and the ERP's x 4/3 is not`, () => {
    const items = erpAsImported(acGr);
    assert.ok(items.length, `${acGr} has lines in the committed cut`);
    const got = planReceiptMoney({ header: hdr(acGr, erpSen), items, bookLine, localCurrency: true });
    assert.equal(got.verdict, "write", got.why);
    assert.equal(got.wantTotal, bookSen, "the target is the book's SubTotal, to the sen");
    assert.equal(got.deltaSen, bookSen - erpSen);
    /* The shape that proves it is a COPY and not a recomputation: the ERP's
       figure is exactly four thirds of the book's, and the discount written is
       the gap the book itself states. */
    assert.equal(erpSen * 3, bookSen * 4, "these three are the book x 4/3 by construction");
    for (const r of got.rows) {
      const bl = bookLine(String(r.item.acDtlKey));
      assert.equal(r.total, Math.round(bl.subTotalSen), "line total is the book's SubTotal verbatim");
      assert.equal(r.unit, Math.round(bl.unitPriceSen), "unit price is the book's UnitPrice verbatim");
      assert.equal(r.disc, Math.max(0, Math.round(bl.qty * bl.unitPriceSen) - Math.round(bl.subTotalSen)));
    }
    assert.ok(got.rows.some((r) => r.disc > 0), "at least one line carries the discount the book states");
  });
}

/* ── IDEMPOTENCE, WHICH IS THE RE-RUN CONTRACT ─────────────────────────────── */
test("a receipt already holding the book's money plans nothing", () => {
  const acGr = "GR-005363";
  const items = [...book.GR.byDtlKey.values()]
    .filter((l) => String(l.docNo).trim() === acGr)
    .map((l, n) => ({
      id: `row-${n}`, itemCode: l.itemKey, acDtlKey: String(l.dtlKey),
      unitPriceSen: Math.round(l.unitPriceSen), lineTotalSen: Math.round(l.subTotalSen),
      discountSen: Math.max(0, Math.round(l.qty * l.unitPriceSen) - Math.round(l.subTotalSen)),
    }));
  const got = planReceiptMoney({ header: hdr(acGr, 352500), items, bookLine, localCurrency: true });
  assert.equal(got.verdict, "agree", got.why);
});

/* ── EVERY REFUSAL IS A VERDICT, NOT AN EXCEPTION ──────────────────────────── */
test("a receipt whose stock really moved is REFUSED and still reports the ringgit", () => {
  const acGr = "GR-005363";
  const got = planReceiptMoney({
    header: hdr(acGr, 470000, { movements: 4 }),
    items: erpAsImported(acGr), bookLine, localCurrency: true,
  });
  assert.equal(got.verdict, "moved-stock");
  assert.match(got.why, /4 inventory movement/);
  assert.equal(got.wantTotal, 352500, "the figure is named even though nothing is written");
  assert.equal(got.deltaSen, -117500);
});

test("a receipt that is not migrated paperwork is REFUSED", () => {
  const got = planReceiptMoney({
    header: hdr("GR-005363", 470000, { migratedNoStock: false }),
    items: erpAsImported("GR-005363"), bookLine, localCurrency: true,
  });
  assert.equal(got.verdict, "moved-stock");
  assert.match(got.why, /not migrated paperwork/);
});

test("one keyless line refuses the WHOLE receipt, never half of it", () => {
  const items = erpAsImported("GR-005363");
  items[0].acDtlKey = null;
  const got = planReceiptMoney({ header: hdr("GR-005363", 470000), items, bookLine, localCurrency: true });
  assert.equal(got.verdict, "keyless");
  assert.equal(got.rows.length, 0, "nothing is planned for the lines that DO carry a key");
});

test("a line key naming another document is REFUSED, never matched by text instead", () => {
  const items = erpAsImported("GR-005363");
  items[0].acDtlKey = "926942"; // a real key — but it is GR-005367's line
  const got = planReceiptMoney({ header: hdr("GR-005363", 470000), items, bookLine, localCurrency: true });
  assert.equal(got.verdict, "foreign-key");
  assert.match(got.why, /926942/);
});

test("a foreign-currency receipt is REFUSED, because a rate is not a discount", () => {
  const got = planReceiptMoney({
    header: hdr("GR-005363", 470000, { currency: "CNY" }),
    items: erpAsImported("GR-005363"), bookLine, localCurrency: false,
  });
  assert.equal(got.verdict, "foreign-currency");
});

/* ── THE RM 55 ONE ──────────────────────────────────────────────────────────
   HC-GR-005326-PO-009953: the run reports AutoCount RM 1,055.00 against our
   RM 1,000.00 and nobody knows why we are RM 55.00 short. The owner: copy the
   book anyway, do not chase the cause first. What is pinned here is that the
   book's own figure for that PAIR really is 1,055.00, so the target is a
   reading and not a guess. */
test("GR-005326 x PO-009953: the book's own pair total is RM 1,055.00", () => {
  const lines = [...book.GR.byDtlKey.values()]
    .filter((l) => String(l.docNo).trim() === "GR-005326" && String(l.fromDocNo ?? "").trim() === "PO-009953");
  assert.equal(lines.length, 2, "two lines of GR-005326 were raised from PO-009953");
  assert.equal(lines.reduce((s, l) => s + Math.round(l.subTotalSen), 0), 105500);
  /* And these two carry no discount at all — the RM 55.00 is NOT a dropped
     discount, which is what tells this one apart from the three above. */
  for (const l of lines) assert.equal(Math.round(l.qty * l.unitPriceSen), Math.round(l.subTotalSen));
});

/* ── ONE SOFA IS ONE BOOK LINE AND N ERP ROWS ───────────────────────────────
 * The first version of this module gave every row sharing a line key that
 * line's whole SubTotal. The production plan run 34302355074 printed the
 * consequence on the first document it reached — `HC-GR-000815 RM 2,867.43 ->
 * RM 8,602.29`, one sofa's price three times — across 105 receipts and
 * RM 199,232.36 of money that does not exist in the book. Nothing was written;
 * the plan is what caught it. This is that document's shape, so the defect
 * cannot come back quietly.
 *
 * The book's OWN figure is the fixture: GR-000815 line 209355 is read out of
 * the committed cut rather than typed, so if the book changes the test changes
 * with it. */
test("three compartment rows of ONE sofa take the book's price ONCE, on the lead", () => {
  const bl = bookLine("209355");
  assert.ok(bl, "GR-000815 line 209355 is in the committed cut");
  assert.equal(Math.round(bl.subTotalSen), 286743, "the book prices that sofa at RM 2,867.43");

  /* Three ERP compartment rows, all carrying that one book line's key — the
     shape mig 0273/0280 creates and the shape prod actually holds. */
  const items = ["5527-Console", "5527-1A(LHF)", "5527-1A(RHF)"].map((code, n) => ({
    id: `row-${n}`, itemCode: code, acDtlKey: "209355",
    unitPriceSen: 0, discountSen: 0, lineTotalSen: 0,
  }));
  const got = planReceiptMoney({
    header: hdr("GR-000815", 286743), items, bookLine, localCurrency: true,
  });

  assert.equal(got.wantTotal, 286743,
    "the DOCUMENT total counts the book LINE once — three times over is RM 8,602.29, which is the bug");
  assert.equal(got.rows.length, 3, "every row is still planned, so none is left stale");
  const [lead, ...rest] = got.rows;
  assert.equal(lead.total, 286743, "the price rides the LEAD piece");
  assert.equal(lead.unit, Math.round(bl.unitPriceSen));
  for (const r of rest) {
    assert.equal(r.total, 0, "every other compartment is zero in both columns");
    assert.equal(r.unit, 0);
    assert.equal(r.disc, 0);
  }
  assert.equal(got.rows.reduce((s, r) => s + r.total, 0), got.wantTotal,
    "the lines still sum to the header, which is what the apply's own verify asserts");
});

test("a receipt whose sofa already carries the book's money on its lead plans nothing", () => {
  const bl = bookLine("209355");
  const items = ["5527-Console", "5527-1A(LHF)", "5527-1A(RHF)"].map((code, n) => ({
    id: `row-${n}`, itemCode: code, acDtlKey: "209355",
    unitPriceSen: n === 0 ? Math.round(bl.unitPriceSen) : 0,
    lineTotalSen: n === 0 ? Math.round(bl.subTotalSen) : 0,
    discountSen: n === 0 ? Math.max(0, Math.round(bl.qty * bl.unitPriceSen) - Math.round(bl.subTotalSen)) : 0,
  }));
  const got = planReceiptMoney({ header: hdr("GR-000815", 286743), items, bookLine, localCurrency: true });
  assert.equal(got.verdict, "agree", got.why);
});

/* ── THE KEYLESS MONEY ARM ──────────────────────────────────────────────────
 * The three receipts the owner ruled on are REFUSED today, and the refusal is
 * real: `HC-GR-005363` holds two `AKEMI BASTION MATT (Q)` rows carrying no line
 * key, no Desc2 and no purchase-order line, against two book rows that differ
 * ONLY in their venue text. Measured on production 2026-09-09, probe run
 * 34314996219. `lib/ac-forced-line-pairing.mjs` is right to refuse to stamp a
 * key there — a wrong key makes the write-back edit somebody else's line — but
 * IDENTITY is not what this module writes. It writes MONEY, and when every
 * candidate book row in a bucket states the same UnitPrice and the same
 * SubTotal, the money is the same whichever row is which. That is FORCED, and
 * it is the only thing this arm claims.
 *
 * Absence of `keylessMoney` is the STRICTER direction — the old whole-receipt
 * refusal — so the parameter is safe to leave off and every test above does.
 */

/** The book's own rows of one receipt, in the shape the caller hands over. */
const bookRowsOf = (acGr) =>
  [...book.GR.byDtlKey.values()]
    .filter((l) => String(l.docNo).trim() === acGr)
    .map((l) => ({
      dtlKey: String(l.dtlKey), code: l.itemKey, qty: Number(l.qty || 0),
      unitPriceSen: Math.round(Number(l.unitPriceSen || 0)),
      subTotalSen: Math.round(Number(l.subTotalSen || 0)),
    }));

/* The ERP's real rows for GR-005363: two keyed, two keyless BASTION. */
const gr5363Erp = () => [
  { id: "bastion-a", itemCode: "AKEMI BASTION MATT (Q)", acDtlKey: null, unitPriceSen: 105000, discountSen: 0, lineTotalSen: 105000 },
  { id: "ultimate", itemCode: "AKEMI ULTIMATE MATT (Q)", acDtlKey: "926913", unitPriceSen: 130000, discountSen: 0, lineTotalSen: 130000 },
  { id: "immortal", itemCode: "AKEMI IMMORTAL MATT (Q)", acDtlKey: "926911", unitPriceSen: 130000, discountSen: 0, lineTotalSen: 130000 },
  { id: "bastion-b", itemCode: "AKEMI BASTION MATT (Q)", acDtlKey: null, unitPriceSen: 105000, discountSen: 0, lineTotalSen: 105000 },
];
/* The importer's own sheet maps `AK-BASTION MATT (Q)` to `AKEMI BASTION MATT
   (Q)`. The caller supplies that translation; the module never guesses one. */
const CODE = {
  "AK-BASTION MATT (Q)": "AKEMI BASTION MATT (Q)",
  "AK-IMMORTAL MATT (Q)": "AKEMI IMMORTAL MATT (Q)",
  "AK-ULTIMATE MATT (Q)": "AKEMI ULTIMATE MATT (Q)",
  "AK-NOBILITY MATT (Q)": "AKEMI NOBILITY MATT (Q)",
  "AK-SOLITUDE MATT (Q)": "HAPPI SLEEP SOLITUDE MATT (Q)",
};
const codeKey = (c) => String(CODE[String(c).trim()] ?? c).trim().toUpperCase();
const keyless5363 = () => ({ bookLines: bookRowsOf("GR-005363"), codeKey });

test("keyless: WITHOUT the parameter the whole-receipt refusal is unchanged", () => {
  const got = planReceiptMoney({
    header: hdr("GR-005363", 470000), items: gr5363Erp(), bookLine, localCurrency: true,
  });
  assert.equal(got.verdict, "keyless");
  assert.equal(got.rows.length, 0);
});

test("keyless: two INTERCHANGEABLE book rows force the money, and it is written", () => {
  const got = planReceiptMoney({
    header: hdr("GR-005363", 470000), items: gr5363Erp(), bookLine, localCurrency: true,
    keylessMoney: keyless5363(),
  });
  assert.equal(got.verdict, "write");
  /* 787.50 + 787.50 + 975.00 + 975.00 — the book's own netTotal for GR-005363.
     Its fifth row, the RM 0.00 free pillow, is not in the ERP and adds nothing. */
  assert.equal(got.wantTotal, 352500);
  const bastion = got.rows.filter((r) => r.item.id.startsWith("bastion"));
  assert.equal(bastion.length, 2);
  for (const r of bastion) {
    assert.equal(r.unit, 105000);
    assert.equal(r.total, 78750, "the BOOK's SubTotal, not qty x price");
    assert.equal(r.disc, 26250, "the gap the book itself states");
  }
});

test("THE ONE THAT MATTERS: book rows that state DIFFERENT money are not forced, and the receipt is still refused", () => {
  const rows = bookRowsOf("GR-005363").map((r) =>
    r.dtlKey === "926909" ? { ...r, subTotalSen: 80000 } : r);
  const got = planReceiptMoney({
    header: hdr("GR-005363", 470000), items: gr5363Erp(), bookLine, localCurrency: true,
    keylessMoney: { bookLines: rows, codeKey },
  });
  assert.equal(got.verdict, "keyless");
  assert.match(got.why, /do not state the same money/);
});

test("a keyless row with no unclaimed book row of its own is refused, never priced at zero", () => {
  const items = gr5363Erp();
  items.push({ id: "extra", itemCode: "AKEMI BASTION MATT (Q)", acDtlKey: null, unitPriceSen: 105000, discountSen: 0, lineTotalSen: 105000 });
  const got = planReceiptMoney({
    header: hdr("GR-005363", 470000), items, bookLine, localCurrency: true, keylessMoney: keyless5363(),
  });
  assert.equal(got.verdict, "keyless");
});

test("an unclaimed book row nothing answers is refused — we do not silently drop a book line", () => {
  const items = gr5363Erp().filter((i) => i.id !== "bastion-b");
  const got = planReceiptMoney({
    header: hdr("GR-005363", 470000), items, bookLine, localCurrency: true, keylessMoney: keyless5363(),
  });
  assert.equal(got.verdict, "keyless");
});

test("a keyless row whose QUANTITY no book row matches is refused", () => {
  const items = gr5363Erp().map((i) => (i.id === "bastion-a" ? { ...i, qty: 2 } : i));
  items[0].qty = 2;
  const got = planReceiptMoney({
    header: hdr("GR-005363", 470000), items, bookLine, localCurrency: true,
    keylessMoney: { bookLines: bookRowsOf("GR-005363").map((r) => (r.dtlKey === "926907" ? { ...r, qty: 3 } : r)), codeKey },
  });
  assert.equal(got.verdict, "keyless");
});

for (const [acGr, erpSen, wantSen, code, unit, sub] of [
  ["GR-005367", 210000, 157500, "AKEMI NOBILITY MATT (Q)", 105000, 78750],
  ["GR-005368", 167800, 125850, "HAPPI SLEEP SOLITUDE MATT (Q)", 83900, 62925],
]) {
  test(`${acGr}: both rows keyless, both book rows the same money — forced`, () => {
    const items = [0, 1].map((n) => ({
      id: `row-${n}`, itemCode: code, acDtlKey: null,
      unitPriceSen: unit, discountSen: 0, lineTotalSen: unit,
    }));
    const got = planReceiptMoney({
      header: hdr(acGr, erpSen), items, bookLine, localCurrency: true,
      keylessMoney: { bookLines: bookRowsOf(acGr), codeKey },
    });
    assert.equal(got.verdict, "write");
    assert.equal(got.wantTotal, wantSen);
    for (const r of got.rows) assert.equal(r.total, sub);
  });
}

test("the keyless arm never stamps a line key — it writes money and nothing else", () => {
  const got = planReceiptMoney({
    header: hdr("GR-005363", 470000), items: gr5363Erp(), bookLine, localCurrency: true,
    keylessMoney: keyless5363(),
  });
  for (const r of got.rows) {
    assert.ok(!Object.hasOwn(r, "acDtlKey"), "a planned row may not carry a key to stamp");
    assert.ok(!Object.hasOwn(r, "dtlKey"), "a planned row may not carry a key to stamp");
    /* `bookDtlKey` is the BOOK's key, on the PLAN, so the verifier can re-derive
       from the account book instead of trusting the plan's arithmetic. It is not
       `linked_ac_dtlkey` and nothing writes it to a line — the writer's SET list
       is unit_price_sen / discount_sen / line_total_sen only. */
    assert.equal(typeof r.bookDtlKey, "string");
    assert.ok(r.bookDtlKey.length > 0, "every planned row names the book row it took its money from");
  }
});

test("every keyless row names a DIFFERENT book row, so the verifier can group them apart", () => {
  const got = planReceiptMoney({
    header: hdr("GR-005363", 470000), items: gr5363Erp(), bookLine, localCurrency: true,
    keylessMoney: keyless5363(),
  });
  const keys = got.rows.map((r) => r.bookDtlKey);
  assert.equal(new Set(keys).size, keys.length, "two rows sharing one book key would double-count that line");
  /* And each one is a real row of THIS receipt. Reading the ERP key alone put
     every keyless row into one group under "" and reported a correct write as
     unverified (run 34318963216). */
  for (const k of keys) assert.equal(String(bookLine(k)?.docNo ?? "").trim(), "GR-005363");
});

test("stock still refuses the keyless arm too: 「库存先不看」 is not bypassed by it", () => {
  const got = planReceiptMoney({
    header: hdr("GR-005363", 470000, { movements: 3 }), items: gr5363Erp(), bookLine, localCurrency: true,
    keylessMoney: keyless5363(),
  });
  assert.equal(got.verdict, "moved-stock");
});
