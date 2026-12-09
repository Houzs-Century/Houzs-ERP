import { describe, expect, test } from "vitest";
import { projectReadyFifo, type ReadySourceChip } from "../src/scm/lib/source-po-trace";

// The owner's READY rule (2026-08-01): a READY line must name the PO its
// allocated stock sits in. The projection walks the SAME two deterministic
// orders the engine itself uses — claims in MRP allocation order (delivery
// date, then doc_no: the caller passes sku.lines in array order, which IS that
// order), lots in FIFO consumption order (received_at ASC, id ASC — the ORDER
// BY inside fn_consume_fifo, 0057→0230). These tests pin the pure walk so the
// projection can never silently drift from "what FIFO will actually consume".

const chips = (m: Map<string, ReadySourceChip[]>, id: string) => m.get(id) ?? [];

describe("projectReadyFifo", () => {
  test("adjustment stock names its document; two adjustments stay two chips", () => {
    const out = projectReadyFifo(
      [{ soItemId: "a", stockQty: 3 }],
      [
        { qty: 1, po: null, adjustment: true, doc: "HC-SA-2612-003" },
        { qty: 5, po: null, adjustment: true, doc: "HC-STK-2612-001" },
      ],
    );
    expect(chips(out, "a")).toEqual([
      { po: null, qty: 1, kind: "adjustment", doc: "HC-SA-2612-003" },
      { po: null, qty: 2, kind: "adjustment", doc: "HC-STK-2612-001" },
    ]);
  });

  test("single claim, single lot: the whole slice names that lot's PO", () => {
    const out = projectReadyFifo(
      [{ soItemId: "a", stockQty: 2 }],
      [{ qty: 5, po: "PO-1", adjustment: false }],
    );
    expect(chips(out, "a")).toEqual([{ po: "PO-1", qty: 2, kind: "po" }]);
  });

  test("a claim spanning two lots carries BOTH POs with the exact split", () => {
    const out = projectReadyFifo(
      [{ soItemId: "a", stockQty: 3 }],
      [
        { qty: 2, po: "PO-1", adjustment: false },
        { qty: 9, po: "PO-2", adjustment: false },
      ],
    );
    expect(chips(out, "a")).toEqual([
      { po: "PO-1", qty: 2, kind: "po" },
      { po: "PO-2", qty: 1, kind: "po" },
    ]);
  });

  test("earlier claims consume first — a later claim starts where they stopped", () => {
    // The GRN batch split the owner screenshotted (2 units, 1+1 across DOs) is
    // the same shape pre-ship: two claims of 1 over a 1-unit lot + a 5-unit lot.
    const out = projectReadyFifo(
      [
        { soItemId: "first", stockQty: 1 },
        { soItemId: "second", stockQty: 1 },
      ],
      [
        { qty: 1, po: "PO-A", adjustment: false },
        { qty: 5, po: "PO-B", adjustment: false },
      ],
    );
    expect(chips(out, "first")).toEqual([{ po: "PO-A", qty: 1, kind: "po" }]);
    expect(chips(out, "second")).toEqual([{ po: "PO-B", qty: 1, kind: "po" }]);
  });

  test("competing claims from OTHER SOs shift this line's lots even when only ours is wanted", () => {
    // Caller passes EVERY claim in the bucket (the allocation order includes
    // competitors); the wanted-filter happens outside the pure walk.
    const out = projectReadyFifo(
      [
        { soItemId: "competitor", stockQty: 4 },
        { soItemId: "ours", stockQty: 2 },
      ],
      [
        { qty: 4, po: "PO-OLD", adjustment: false },
        { qty: 4, po: "PO-NEW", adjustment: false },
      ],
    );
    expect(chips(out, "ours")).toEqual([{ po: "PO-NEW", qty: 2, kind: "po" }]);
  });

  test("an adjustment-sourced lot yields a STOCK ADJ chip, not a blank", () => {
    const out = projectReadyFifo(
      [{ soItemId: "a", stockQty: 2 }],
      [{ qty: 2, po: null, adjustment: true }],
    );
    expect(chips(out, "a")).toEqual([{ po: null, qty: 2, kind: "adjustment" }]);
  });

  test("a lot with no po, no document and no PC Receive is plain stock in its warehouse", () => {
    const out = projectReadyFifo(
      [{ soItemId: "a", stockQty: 2 }],
      [{ qty: 2, po: null, adjustment: false, warehouse: "KL WAREHOUSE" }],
    );
    expect(chips(out, "a")).toEqual([{ po: null, kind: "stock", warehouse: "KL WAREHOUSE", qty: 2 }]);
  });

  test("a PC Receive lot is consignment, never the PC Order number its batch carries", () => {
    const out = projectReadyFifo(
      [{ soItemId: "a", stockQty: 1 }],
      [{ qty: 1, po: "2990-PCO-2612-001", adjustment: false, consignment: true, doc: "2990-PCR-2612-004" }],
    );
    expect(chips(out, "a")).toEqual([{ po: null, kind: "consignment", doc: "2990-PCR-2612-004", qty: 1 }]);
  });

  test("mixed lots merge per PO and keep adjustment separate", () => {
    const out = projectReadyFifo(
      [{ soItemId: "a", stockQty: 6 }],
      [
        { qty: 2, po: "PO-1", adjustment: false },
        { qty: 1, po: null, adjustment: true },
        { qty: 2, po: "PO-1", adjustment: false },
        { qty: 5, po: "PO-2", adjustment: false },
      ],
    );
    expect(chips(out, "a")).toEqual([
      { po: "PO-1", qty: 4, kind: "po" },
      { po: "PO-2", qty: 1, kind: "po" },
      { po: null, qty: 1, kind: "adjustment" },
    ]);
  });

  test("stock figure exceeding the open lots (balances drift) truncates honestly", () => {
    const out = projectReadyFifo(
      [{ soItemId: "a", stockQty: 5 }],
      [{ qty: 2, po: "PO-1", adjustment: false }],
    );
    // Only the 2 covered units carry a chip; the 3-unit tail names nothing.
    expect(chips(out, "a")).toEqual([{ po: "PO-1", qty: 2, kind: "po" }]);
  });

  test("zero/negative claim quantities are skipped without consuming lots", () => {
    const out = projectReadyFifo(
      [
        { soItemId: "zero", stockQty: 0 },
        { soItemId: "real", stockQty: 1 },
      ],
      [{ qty: 1, po: "PO-1", adjustment: false }],
    );
    expect(out.has("zero")).toBe(false);
    expect(chips(out, "real")).toEqual([{ po: "PO-1", qty: 1, kind: "po" }]);
  });

  test("chips sort by PO number (numeric-aware), adjustment last", () => {
    const out = projectReadyFifo(
      [{ soItemId: "a", stockQty: 3 }],
      [
        { qty: 1, po: "PO-10", adjustment: false },
        { qty: 1, po: "PO-2", adjustment: false },
        { qty: 1, po: null, adjustment: true },
      ],
    );
    expect(chips(out, "a").map((c) => c.po)).toEqual(["PO-2", "PO-10", null]);
  });

  test("stock adjustment lines stay apart by line ref and carry a typed batch label", () => {
    const out = projectReadyFifo(
      [{ soItemId: "a", stockQty: 3 }],
      [
        { qty: 1, po: null, adjustment: true, doc: "HC-SA-2612-269-001" },
        { qty: 1, po: null, adjustment: true, doc: "HC-SA-2612-269-002" },
        { qty: 1, po: null, adjustment: true, doc: "HC-SA-2612-269-003", label: "PO-SAD-001" },
      ],
    );
    expect(chips(out, "a")).toEqual([
      { po: null, qty: 1, kind: "adjustment", doc: "HC-SA-2612-269-001" },
      { po: null, qty: 1, kind: "adjustment", doc: "HC-SA-2612-269-002" },
      { po: null, qty: 1, kind: "adjustment", doc: "HC-SA-2612-269-003", label: "PO-SAD-001" },
    ]);
  });
});

// ── HEADER ≡ ∪(lines) — the 2990-DO-2607-017 phantom-chip invariant ─────────
// The DO list header showed {006, 007, 011, 021} while the drill's items
// resolved {006, 007, 021}: the old byDo rollup unioned EVERY ledger row keyed
// to the DO, including buckets no physical line owns (re-pointed consumption /
// drifted variant key). unionLineTraces derives the header from the LINES, so
// an orphan bucket can never surface again.
import { unionLineTraces, unionSoLineChips, type BucketTrace } from "../src/scm/lib/source-po-trace";

const bt = (pos: string[], adjQty = 0): BucketTrace => ({ pos, adjQty });

describe("unionLineTraces — header equals the union of the lines", () => {
  test("a mixed sofa/non-sofa/service DO: header = exactly the union of its PHYSICAL lines; the orphan ledger bucket is excluded", () => {
    // Variant-less lines compute vk '' — the fixture pins every LINE bucket to
    // '' and gives the ORPHAN a drifted (quote-doubled) vk no line computes,
    // the exact shape behind DO-2607-017's phantom fourth chip.
    const byBucket = new Map<string, BucketTrace>([
      ["do-17::KETTA::", bt(["2990-PO-2606-006"])],            // sofa line (movement-batched)
      ["do-17::TRION::", bt(["2990-PO-2606-007"])],            // bedframe line (consumed lots)
      ["do-17::NTYR-PILLOW::", bt(["2990-PO-2606-021"])],      // accessories line
      ["do-17::NTYR-PILLOW::legheight=1\"\"", bt(["2990-PO-2606-011"])], // ORPHAN — no line owns this bucket
    ]);
    const out = unionLineTraces(byBucket, [
      { docKey: "do-17", bucketDoId: "do-17", itemCode: "KETTA", itemGroup: "sofa", variants: null },
      { docKey: "do-17", bucketDoId: "do-17", itemCode: "TRION", itemGroup: "bedframe", variants: null },
      { docKey: "do-17", bucketDoId: "do-17", itemCode: "NTYR-PILLOW", itemGroup: "accessories", variants: null },
      // service line — excluded even when a ledger bucket matches its code
      { docKey: "do-17", bucketDoId: "do-17", itemCode: "DELIVERY-FEE", itemGroup: "service", variants: null },
    ]);
    // Header = EXACTLY the three line-owned POs; the phantom 011 stays out.
    expect(out.get("do-17")!.pos).toEqual([
      "2990-PO-2606-006", "2990-PO-2606-007", "2990-PO-2606-021",
    ]);
  });

  test("bound-PO fallback fills ONLY lines whose ledger trace is empty (the drill's rule)", () => {
    const byBucket = new Map<string, BucketTrace>([
      ["do-1::A::", bt(["PO-1"])],
    ]);
    const out = unionLineTraces(byBucket, [
      { docKey: "do-1", bucketDoId: "do-1", itemCode: "A", itemGroup: "mattress", variants: null, fallbackPo: "PO-IGNORED" },
      { docKey: "do-1", bucketDoId: "do-1", itemCode: "B", itemGroup: "mattress", variants: null, fallbackPo: "PO-9" },
    ]);
    expect(out.get("do-1")!.pos).toEqual(["PO-1", "PO-9"]);
  });

  test("a bucket shared by two lines counts its adjustment once", () => {
    const byBucket = new Map<string, BucketTrace>([
      ["do-1::A::", bt([], 2)],
    ]);
    const out = unionLineTraces(byBucket, [
      { docKey: "do-1", bucketDoId: "do-1", itemCode: "A", itemGroup: "mattress", variants: null },
      { docKey: "do-1", bucketDoId: "do-1", itemCode: "A", itemGroup: "mattress", variants: null },
    ]);
    expect(out.get("do-1")!.adjQty).toBe(2); // not 4
  });

  test("service lines contribute nothing, even with a matching ledger bucket", () => {
    const byBucket = new Map<string, BucketTrace>([
      ["do-1::DELIVERY::", bt(["PO-5"])],
    ]);
    const out = unionLineTraces(byBucket, [
      { docKey: "do-1", bucketDoId: "do-1", itemCode: "DELIVERY", itemGroup: "service", variants: null },
    ]);
    expect(out.has("do-1")).toBe(false);
  });
});

describe("unionSoLineChips — the SO list PO No. union (defect 2026-08-02-A)", () => {
  test("unions shipped and READY chips per SO; adjustment folds to one flag", () => {
    const out = unionSoLineChips(
      [
        { id: "l1", docNo: "SO-1" },
        { id: "l2", docNo: "SO-1" },
        { id: "l3", docNo: "SO-2" },
      ],
      new Map([["l1", bt(["2990-PO-2606-021"])]]),
      new Map([
        ["l2", [{ po: "2990-PO-2606-006", qty: 1, kind: "po" as const }]],
        ["l3", [{ po: null, qty: 1, kind: "adjustment" as const }]],
      ]),
      new Set(),
    );
    expect(out.get("SO-1")).toEqual({ pos: ["2990-PO-2606-006", "2990-PO-2606-021"], adj: false });
    expect(out.get("SO-2")).toEqual({ pos: [], adj: true });
  });

  test("READY chips are suppressed for fully-shipped lines (the drill's precedence)", () => {
    const out = unionSoLineChips(
      [{ id: "l1", docNo: "SO-1" }],
      new Map([["l1", bt(["PO-A"])]]),
      new Map([["l1", [{ po: "PO-STALE", qty: 1, kind: "po" as const }]]]),
      new Set(["l1"]),
    );
    expect(out.get("SO-1")).toEqual({ pos: ["PO-A"], adj: false });
  });

  test("an SO with nothing resolved is absent (the list renders its dash)", () => {
    const out = unionSoLineChips(
      [{ id: "l1", docNo: "SO-1" }],
      new Map(),
      new Map(),
      new Set(),
    );
    expect(out.has("SO-1")).toBe(false);
  });
});

// ── BUG-103 — an un-batched line names its OWN SO line's received PO ─────────
// HC-DO-2610-154 shipped 3 CODY-(Q) for HC-SO-013109. Plain FIFO consumed the 1
// unit of HC-PO-2609-187 (raised for HC-SO-010769) plus 2 un-numbered AutoCount
// cutover units, so the DO printed 2609-187 while the warehouse had the goods
// under HC-PO-009812, the PO raised for this SO line.
import { classifyLots, preferReceivedBoundPo, traceDoShipmentSources } from "../src/scm/lib/source-po-trace";

describe("preferReceivedBoundPo", () => {
  const received = new Map([
    ["so-cody", [{ itemCode: "CODY-(Q)", poNumber: "HC-PO-009812" }]],
  ]);

  test("a FIFO bucket whose line has a received bound PO names that PO, not the consumed lot's", () => {
    const out = preferReceivedBoundPo(
      new Map([["do-154::CODY-(Q)::v", bt(["HC-PO-2609-187"])]]),
      new Set(),
      [{ bucket: "do-154::CODY-(Q)::v", itemCode: "CODY-(Q)", soItemId: "so-cody" }],
      received,
    );
    expect(out.get("do-154::CODY-(Q)::v")).toEqual(bt(["HC-PO-009812"]));
  });

  test("a batched bucket (sofa dye lot / drop-ship) keeps the ledger answer", () => {
    const out = preferReceivedBoundPo(
      new Map([["do-1::CODY-(Q)::v", bt(["PO-BATCH"])]]),
      new Set(["do-1::CODY-(Q)::v"]),
      [{ bucket: "do-1::CODY-(Q)::v", itemCode: "CODY-(Q)", soItemId: "so-cody" }],
      received,
    );
    expect(out.get("do-1::CODY-(Q)::v")).toEqual(bt(["PO-BATCH"]));
  });

  test("a line with no received bound PO keeps the ledger answer", () => {
    const out = preferReceivedBoundPo(
      new Map([["do-1::A::", bt(["PO-FIFO"], 1)]]),
      new Set(),
      [{ bucket: "do-1::A::", itemCode: "A", soItemId: "so-unbound" }],
      received,
    );
    expect(out.get("do-1::A::")).toEqual(bt(["PO-FIFO"], 1));
  });

  test("a bound PO for a different item (substituted line) does not count", () => {
    const out = preferReceivedBoundPo(
      new Map([["do-1::OTHER::", bt(["PO-FIFO"])]]),
      new Set(),
      [{ bucket: "do-1::OTHER::", itemCode: "OTHER", soItemId: "so-cody" }],
      received,
    );
    expect(out.get("do-1::OTHER::")).toEqual(bt(["PO-FIFO"]));
  });

  test("a bucket shared by two SO lines switches only when BOTH have a received PO", () => {
    const bucket = "do-1::CODY-(Q)::v";
    const both = preferReceivedBoundPo(
      new Map([[bucket, bt(["PO-FIFO"])]]),
      new Set(),
      [
        { bucket, itemCode: "CODY-(Q)", soItemId: "so-cody" },
        { bucket, itemCode: "CODY-(Q)", soItemId: "so-cody-2" },
      ],
      new Map([...received, ["so-cody-2", [{ itemCode: "CODY-(Q)", poNumber: "HC-PO-2609-187" }]]]),
    );
    expect(both.get(bucket)).toEqual(bt(["HC-PO-2609-187", "HC-PO-009812"]));

    const one = preferReceivedBoundPo(
      new Map([[bucket, bt(["PO-FIFO"])]]),
      new Set(),
      [
        { bucket, itemCode: "CODY-(Q)", soItemId: "so-cody" },
        { bucket, itemCode: "CODY-(Q)", soItemId: "so-unbound" },
      ],
      received,
    );
    expect(one.get(bucket)).toEqual(bt(["PO-FIFO"]));
  });
});

/* Minimal PostgREST stand-in: enough of select/eq/in/gt/not for the forward
   trace's reads, filtering the seeded rows the way the real query would. */
function fakeSb(tables: Record<string, Array<Record<string, unknown>>>) {
  return {
    from(table: string) {
      const preds: Array<(r: Record<string, unknown>) => boolean> = [];
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => { preds.push((r) => r[c] === v); return q; },
        in: (c: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[c])); return q; },
        gt: (c: string, v: number) => { preds.push((r) => Number(r[c]) > v); return q; },
        not: (c: string) => { preds.push((r) => r[c] != null); return q; },
        then: (res: (v: { data: unknown[]; error: null }) => unknown) =>
          res({ data: (tables[table] ?? []).filter((r) => preds.every((p) => p(r))), error: null }),
      };
      return q;
    },
  };
}

describe("traceDoShipmentSources — HC-DO-2610-154", () => {
  const cody = { item_code: "CODY-(Q)", item_group: "bedframe", variants: null };
  const seed = (extra: Record<string, Array<Record<string, unknown>>> = {}) => fakeSb({
    inventory_movements: [],
    inventory_lot_consumptions: [
      { source_doc_type: "DO", source_doc_id: "do-154", lot_id: "lot-187", item_code: "CODY-(Q)", variant_key: "", qty_consumed: 1 },
      { source_doc_type: "DO", source_doc_id: "do-154", lot_id: "lot-ac", item_code: "CODY-(Q)", variant_key: "", qty_consumed: 2 },
    ],
    inventory_lots: [
      { id: "lot-187", batch_no: "HC-PO-2609-187", source_doc_type: "GRN", source_doc_id: "grn-1" },
      { id: "lot-ac", batch_no: null, source_doc_type: "AC_CUTOVER", source_doc_id: null },
    ],
    delivery_orders: [{ id: "do-154", company_id: 1 }],
    delivery_order_items: [{ delivery_order_id: "do-154", so_item_id: "so-013109-cody", ...cody }],
    purchase_order_items: [
      { so_item_id: "so-013109-cody", item_code: "CODY-(Q)", purchase_order_id: "po-9812", received_qty: 3 },
      { so_item_id: "so-010769-cody", item_code: "CODY-(Q)", purchase_order_id: "po-187", received_qty: 1 },
    ],
    purchase_orders: [
      { id: "po-9812", po_number: "HC-PO-009812", status: "RECEIVED" },
      { id: "po-187", po_number: "HC-PO-2609-187", status: "RECEIVED" },
    ],
    ...extra,
  });

  test("the CODY line and the DO rollup name HC-PO-009812", async () => {
    const out = await traceDoShipmentSources(seed(), ["do-154"]);
    expect(out.byBucket.get("do-154::CODY-(Q)::")).toEqual(bt(["HC-PO-009812"]));
    expect(out.byDo.get("do-154")).toEqual(bt(["HC-PO-009812"]));
  });

  test("before the SO's own PO has received anything, the FIFO answer stands", async () => {
    const out = await traceDoShipmentSources(seed({
      purchase_order_items: [
        { so_item_id: "so-013109-cody", item_code: "CODY-(Q)", purchase_order_id: "po-9812", received_qty: 0 },
      ],
    }), ["do-154"]);
    expect(out.byBucket.get("do-154::CODY-(Q)::")).toEqual(bt(["HC-PO-2609-187"]));
  });

  test("2990 (company 2) pools: the FIFO answer stands", async () => {
    const out = await traceDoShipmentSources(seed({
      delivery_orders: [{ id: "do-154", company_id: 2 }],
    }), ["do-154"]);
    expect(out.byBucket.get("do-154::CODY-(Q)::")).toEqual(bt(["HC-PO-2609-187"]));
  });

  test("a cancelled bound PO does not count", async () => {
    const out = await traceDoShipmentSources(seed({
      purchase_orders: [{ id: "po-9812", po_number: "HC-PO-009812", status: "CANCELLED" }],
    }), ["do-154"]);
    expect(out.byBucket.get("do-154::CODY-(Q)::")).toEqual(bt(["HC-PO-2609-187"]));
  });
});

describe("traceDoShipmentSources — only company-1 hard-bound lines switch", () => {
  const base = (line: Record<string, unknown>) => fakeSb({
    inventory_movements: [],
    inventory_lot_consumptions: [
      { source_doc_type: "DO", source_doc_id: "do-1", lot_id: "lot-x", item_code: "X", variant_key: "", qty_consumed: 1 },
    ],
    inventory_lots: [{ id: "lot-x", batch_no: "PO-LEDGER", source_doc_type: "GRN", source_doc_id: "g" }],
    delivery_orders: [{ id: "do-1", company_id: 1 }],
    delivery_order_items: [{ delivery_order_id: "do-1", so_item_id: "so-1", item_code: "X", variants: null, committed_po_batch_no: null, ...line }],
    purchase_order_items: [{ so_item_id: "so-1", item_code: "X", purchase_order_id: "po-own", received_qty: 1 }],
    purchase_orders: [{ id: "po-own", po_number: "PO-OWN", status: "RECEIVED" }],
  });

  test("a sofa line", async () => {
    const out = await traceDoShipmentSources(base({ item_group: "sofa" }), ["do-1"]);
    expect(out.byBucket.get("do-1::X::")).toEqual(bt(["PO-LEDGER"]));
  });

  test("a bedframe shipped against a committed incoming PO keeps the ledger", async () => {
    const out = await traceDoShipmentSources(base({ item_group: "bedframe", committed_po_batch_no: "PO-LEDGER" }), ["do-1"]);
    expect(out.byBucket.get("do-1::X::")).toEqual(bt(["PO-LEDGER"]));
  });

  test("a standard mattress or accessory pools, so the FIFO answer stands", async () => {
    for (const item_group of ["mattress", "accessory"]) {
      const out = await traceDoShipmentSources(base({ item_group }), ["do-1"]);
      expect(out.byBucket.get("do-1::X::")).toEqual(bt(["PO-LEDGER"]));
    }
  });

  test("a sofa accessory (fabric_accessory) is hard-bound and switches", async () => {
    const out = await traceDoShipmentSources(base({ item_group: "fabric_accessory" }), ["do-1"]);
    expect(out.byBucket.get("do-1::X::")).toEqual(bt(["PO-OWN"]));
  });
});

/* A lot sourced from a DO is units a shipped-DO edit gave back while the return
   to the original lot was failing (production lots 4fd703ae / 60d356b9, CODY-(K),
   2026-11-10). Read on its own it has no GRN and no PO. Its origin is the lot the
   same DO consumed in the same bucket. */
describe("classifyLots — a DO return lot follows its DO back to the paying lot", () => {
  const LEG4 = 'fabriccode=bf-01|gap=12"|divanheight=8"|legheight=4"';
  const tables = () => ({
    inventory_lots: [
      { id: "lot-4fd7", batch_no: null, source_doc_type: "DO", source_doc_id: "do-016", warehouse_id: "wh-kl", item_code: "CODY-(K)", variant_key: LEG4 },
      { id: "lot-a4d7", batch_no: "2990-PO-2610-028", source_doc_type: "GRN", source_doc_id: "grn-2611-010", warehouse_id: "wh-kl", item_code: "CODY-(K)", variant_key: LEG4 },
      { id: "lot-other", batch_no: "PO-ELSEWHERE", source_doc_type: "GRN", source_doc_id: "grn-x", warehouse_id: "wh-pj", item_code: "CODY-(K)", variant_key: LEG4 },
    ],
    inventory_lot_consumptions: [
      { id: "c1", source_doc_type: "DO", source_doc_id: "do-016", lot_id: "lot-a4d7", warehouse_id: "wh-kl", item_code: "CODY-(K)", variant_key: LEG4, qty_consumed: 1, consumed_at: "2026-11-10T02:28:26Z" },
      { id: "c2", source_doc_type: "DO", source_doc_id: "do-016", lot_id: "lot-other", warehouse_id: "wh-pj", item_code: "CODY-(K)", variant_key: LEG4, qty_consumed: 1, consumed_at: "2026-11-10T03:00:00Z" },
    ],
    inventory_movements: [],
  });

  test("the return lot classifies as the PO of the lot its DO consumed in that warehouse and bucket", async () => {
    const out = await classifyLots(fakeSb(tables()), ["lot-4fd7"]);
    expect(out.get("lot-4fd7")).toEqual({ po: "2990-PO-2610-028", adjustment: false });
  });

  test("a later DO that consumed the return lot traces to that PO", async () => {
    const t = tables();
    t.inventory_lot_consumptions.push({ id: "c3", source_doc_type: "DO", source_doc_id: "do-next", lot_id: "lot-4fd7", warehouse_id: "wh-kl", item_code: "CODY-(K)", variant_key: LEG4, qty_consumed: 1, consumed_at: "2026-11-11T01:00:00Z" });
    const out = await traceDoShipmentSources(fakeSb({ ...t, delivery_orders: [{ id: "do-next", company_id: 2 }], delivery_order_items: [] }), ["do-next"]);
    expect(out.byBucket.get(`do-next::CODY-(K)::${LEG4}`)).toEqual(bt(["2990-PO-2610-028"]));
  });

  test("with nothing consumed behind it, the return lot stays without a PO", async () => {
    const t = tables();
    t.inventory_lot_consumptions = [];
    const out = await classifyLots(fakeSb(t), ["lot-4fd7"]);
    expect(out.get("lot-4fd7")).toEqual({ po: null, adjustment: false });
  });
});
