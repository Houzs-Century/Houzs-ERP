import { describe, expect, test } from "vitest";
import { parseProvenanceNote } from "../src/scm/routes/document-flow";
import {
  buildStoredOrigins,
  candidateDocsForPo,
  goodsAssignments,
  mergeAssignments,
  openSkusOf,
  effectiveStoredLinks,
  summarizeOrigins,
  type OriginAssignment,
  type SkuOrigin,
} from "../src/scm/routes/po-so-coverage";
import {
  mrpLineCoverage,
  mrpReverseCoverage,
  type MrpResult,
  type MrpSku,
  type MrpLine,
} from "../src/scm/routes/mrp";

// The owner's model (2026-07-25, refined): the PO's "Assigned SO" is the exact
// REVERSE of the SO's "Assigned PO", both off the ONE MRP engine, and it is
// FLOATING until the goods ship. Since 2026-12-01 the Assigned SO is where the
// goods are now: shipped > reserved > open qty (MRP, else the live bought-for
// SO) > Stock. These tests pin the pure pieces + the SO↔PO symmetry.

describe("parseProvenanceNote", () => {
  test("extracts the SO doc numbers a bulk PO records in its note", () => {
    expect(parseProvenanceNote("From SOs: SO-2606-033, SO-2606-034"))
      .toEqual(["SO-2606-033", "SO-2606-034"]);
    expect(parseProvenanceNote("From SOs: SO-2606-033,SO-2606-034"))
      .toEqual(["SO-2606-033", "SO-2606-034"]);
  });

  test("accepts the singular 'From SO:' label and de-dupes", () => {
    expect(parseProvenanceNote("From SO: SO-9")).toEqual(["SO-9"]);
    expect(parseProvenanceNote("From SOs: SO-1, SO-1, SO-2")).toEqual(["SO-1", "SO-2"]);
  });

  test("a plain note with no 'From SOs:' label, or empty input, yields nothing", () => {
    expect(parseProvenanceNote("Deliver to loading bay 3")).toEqual([]);
    expect(parseProvenanceNote("")).toEqual([]);
    expect(parseProvenanceNote(null)).toEqual([]);
    expect(parseProvenanceNote(undefined)).toEqual([]);
  });
});

describe("buildStoredOrigins (linkage B — the PO's stored raise-link origin, STATIC)", () => {
  const hdr = (doc_no: string, over: Partial<{ customer_delivery_date: string | null; amended_delivery_date: string | null }> = {}) =>
    ({ doc_no, customer_delivery_date: null, amended_delivery_date: null, ...over });

  test("(c) a PO raised from an SO returns its REAL origin SO + effective delivery date, marked STATIC", () => {
    const origins = buildStoredOrigins(
      ["BF-15"],
      [hdr("SO-2606-033", { customer_delivery_date: "2026-08-01" })],
      [{ doc_no: "SO-2606-033", item_code: "BF-15" }],
    );
    expect(origins.get("BF-15")).toEqual([
      { soDocNo: "SO-2606-033", deliveryDate: "2026-08-01", locked: true, source: "linked" },
    ]);
  });

  test("amended_delivery_date wins over customer_delivery_date (effective date)", () => {
    const origins = buildStoredOrigins(
      ["MAT-7"],
      [hdr("SO-1", { customer_delivery_date: "2026-08-01", amended_delivery_date: "2026-09-15" })],
      [{ doc_no: "SO-1", item_code: "MAT-7" }],
    );
    expect(origins.get("MAT-7")?.[0].deliveryDate).toBe("2026-09-15");
  });

  test("a genuine stock PO with no matching origin SO yields NO assignment", () => {
    expect(buildStoredOrigins(["STOCK-99"], [hdr("SO-1")], [{ doc_no: "SO-1", item_code: "BF-15" }]).size).toBe(0);
    expect(buildStoredOrigins(["BF-15"], [], []).size).toBe(0);
  });

  test("one SKU raised across two SOs lists both, earliest delivery date first", () => {
    const origins = buildStoredOrigins(
      ["BF-15"],
      [
        hdr("SO-A", { customer_delivery_date: "2026-08-10" }),
        hdr("SO-B", { customer_delivery_date: "2026-08-02" }),
      ],
      [
        { doc_no: "SO-A", item_code: "BF-15" },
        { doc_no: "SO-B", item_code: "BF-15" },
      ],
    );
    expect(origins.get("BF-15")?.map((a) => a.soDocNo)).toEqual(["SO-B", "SO-A"]);
  });

  test("null-safe on undefined inputs", () => {
    expect(buildStoredOrigins(undefined as never, undefined as never, undefined as never).size).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// mig 0235 — effectiveStoredLinks: the allocation-aware layer (b) links. A line
// WITH allocations reads THEM as the authoritative fine-grained answer (its own
// single so_item_id is superseded — never both, so never a double count); a
// line WITHOUT keeps the 1:1 so_item_id fast path. The owner's case: one qty-5
// MAKOTO line on 2990-PO-2606-023 covering SO-036 x1 + SO-029 x1 + 3 stock.
// ─────────────────────────────────────────────────────────────────────────────
describe("effectiveStoredLinks (allocations ∪ so_item_id, allocations win per line)", () => {
  const line = (id: string, code: string, so: string | null) =>
    ({ id, item_code: code, so_item_id: so });

  test("a line with NO allocations keeps its single so_item_id (the 1:1 fast path)", () => {
    const eff = effectiveStoredLinks([line("L1", "BF-15", "so-1")], new Map());
    expect(eff.soItemIds).toEqual(["so-1"]);
    expect(eff.linkedSkus.has("BF-15")).toBe(true);
  });

  test("the consolidated line: allocations name SEVERAL SOs — all become layer (b) links", () => {
    const allocs = new Map([
      ["L1", [{ so_item_id: "so-036" }, { so_item_id: "so-029" }, { so_item_id: null }]],
    ]);
    const eff = effectiveStoredLinks([line("L1", "MAKOTO-Q", null)], allocs);
    expect(eff.soItemIds.sort()).toEqual(["so-029", "so-036"]);
    // An allocation IS a stored link — the SKU counts as stored-linked.
    expect(eff.linkedSkus.has("MAKOTO-Q")).toBe(true);
  });

  test("where BOTH exist, allocations WIN — the line's own so_item_id is not unioned in", () => {
    const allocs = new Map([["L1", [{ so_item_id: "so-NEW" }]]]);
    const eff = effectiveStoredLinks([line("L1", "BF-15", "so-OLD")], allocs);
    expect(eff.soItemIds).toEqual(["so-NEW"]); // so-OLD superseded, not double-counted
  });

  test("an ALL-STOCK split overrules a stale single link — no links, SKU not stored-linked", () => {
    const allocs = new Map([["L1", [{ so_item_id: null }, { so_item_id: null }]]]);
    const eff = effectiveStoredLinks([line("L1", "BF-15", "so-OLD")], allocs);
    expect(eff.soItemIds).toEqual([]);
    expect(eff.linkedSkus.has("BF-15")).toBe(false);
  });

  test("mixed lines: each line resolves independently, ids de-dupe across lines", () => {
    const allocs = new Map([["L1", [{ so_item_id: "so-1" }]]]);
    const eff = effectiveStoredLinks(
      [line("L1", "BF-15", "so-ignored"), line("L2", "MAT-7", "so-1"), line("L3", "STK-9", null)],
      allocs,
    );
    expect(eff.soItemIds).toEqual(["so-1"]); // L1 via allocation + L2 via fast path, de-duped
    expect(eff.linkedSkus.has("BF-15")).toBe(true);
    expect(eff.linkedSkus.has("MAT-7")).toBe(true);
    expect(eff.linkedSkus.has("STK-9")).toBe(false);
  });

  test("null-safe on undefined input", () => {
    const eff = effectiveStoredLinks(undefined as never, new Map());
    expect(eff.soItemIds).toEqual([]);
    expect(eff.linkedSkus.size).toBe(0);
  });
});

describe("goodsAssignments (where the PO's goods are now — shipped / reserved)", () => {
  test("one row per SO with its units; newest DO order kept; the SO's delivery date attached", () => {
    const g = goodsAssignments(
      {
        shipped: [
          { itemCode: "BF-15", soDocNo: "SO-NEW", doId: "d2", doNo: "DO-2", qty: 1, at: "2026-11-05" },
          { itemCode: "BF-15", soDocNo: "SO-OLD", doId: "d1", doNo: "DO-1", qty: 2, at: "2026-10-01" },
        ],
        reserved: [{ itemCode: "BF-15", soDocNo: "SO-HOLD", soItemId: "i9", qty: 1 }],
      },
      new Map([["SO-NEW", "2026-11-05"], ["SO-OLD", "2026-10-01"], ["SO-HOLD", null]]),
    );
    expect(g.shipped.get("BF-15")).toEqual([
      { soDocNo: "SO-NEW", deliveryDate: "2026-11-05", locked: true, source: "delivered", qty: 1 },
      { soDocNo: "SO-OLD", deliveryDate: "2026-10-01", locked: true, source: "delivered", qty: 2 },
    ]);
    expect(g.reserved.get("BF-15")).toEqual([
      { soDocNo: "SO-HOLD", deliveryDate: null, locked: true, source: "reserved", qty: 1 },
    ]);
  });

  test("nothing traced -> both maps empty", () => {
    const g = goodsAssignments(undefined, new Map());
    expect(g.shipped.size).toBe(0);
    expect(g.reserved.size).toBe(0);
  });
});

describe("mergeAssignments (Assigned SO = where the goods are now)", () => {
  const a = (soDocNo: string, source: OriginAssignment["source"], qty?: number): OriginAssignment =>
    ({ soDocNo, deliveryDate: "2026-08-01", locked: source !== "mrp", source, ...(qty != null ? { qty } : {}) });
  const none = { shipped: new Map<string, OriginAssignment[]>(), reserved: new Map<string, OriginAssignment[]>() };
  const goods = (shipped: OriginAssignment[], reserved: OriginAssignment[] = []) => ({
    shipped: new Map([["BF-15", shipped]]), reserved: new Map([["BF-15", reserved]]),
  });

  test("2990-PO-2606-010: bought for a cancelled SO, goods shipped for another -> the shipped SO, bought-for only as provenance", () => {
    const merged = mergeAssignments(
      ["XAMMAR-2A(LHF)"],
      { shipped: new Map([["XAMMAR-2A(LHF)", [a("2990-SO-2610-042", "delivered", 1)]]]), reserved: new Map() },
      new Map([["XAMMAR-2A(LHF)", [a("2990-SO-2606-001", "linked")]]]),
      new Map(),
      new Set(),
      new Set(),
    );
    expect(merged[0].assignments).toEqual([a("2990-SO-2610-042", "delivered", 1)]);
    expect(merged[0].provenance.map((x) => x.soDocNo)).toEqual(["2990-SO-2606-001"]);
  });

  test("received and on the shelf, held by a live SO -> that SO", () => {
    const merged = mergeAssignments(
      ["BF-15"], goods([], [a("SO-C", "reserved", 1)]), new Map([["BF-15", [a("SO-A", "linked")]]]), new Map(), new Set(), new Set(),
    );
    expect(merged[0].assignments.map((x) => x.soDocNo)).toEqual(["SO-C"]);
  });

  test("received and free -> no assignment (Stock), even with a bought-for SO", () => {
    const merged = mergeAssignments(
      ["BF-15"], none, new Map([["BF-15", [a("SO-A", "linked")]]]), new Map(), new Set(["BF-15"]), new Set(),
    );
    expect(merged).toEqual([]);
  });

  test("open qty with no MRP answer -> the live SO it was bought for", () => {
    const merged = mergeAssignments(
      ["BF-15"], none, new Map([["BF-15", [a("SO-A", "linked")]]]), new Map(), new Set(["BF-15"]), new Set(["BF-15"]),
    );
    expect(merged[0].assignments.map((x) => x.soDocNo)).toEqual(["SO-A"]);
    expect(merged[0].storedLink).toBe(true);
  });

  test("open qty: MRP's assignment outranks the bought-for SO (2990-0023 / owner 2026-11-19)", () => {
    const merged = mergeAssignments(
      ["BF-15"], none, new Map([["BF-15", [a("SO-A", "linked")]]]), new Map([["BF-15", [a("SO-M", "mrp")]]]), new Set(), new Set(["BF-15"]),
    );
    expect(merged[0].assignments.map((x) => x.soDocNo)).toEqual(["SO-M"]);
  });

  test("a split line lists every place: shipped first (newest DO first), then held, then still to come; deduped", () => {
    const merged = mergeAssignments(
      ["BF-15"],
      goods([a("SO-B", "delivered", 1), a("SO-OLD", "delivered", 1)], [a("SO-C", "reserved", 1)]),
      new Map(),
      new Map([["BF-15", [a("SO-D", "mrp"), a("SO-B", "mrp")]]]),
      new Set(),
      new Set(["BF-15"]),
    );
    expect(merged[0].assignments.map((x) => [x.soDocNo, x.source])).toEqual([
      ["SO-B", "delivered"], ["SO-OLD", "delivered"], ["SO-C", "reserved"], ["SO-D", "mrp"],
    ]);
  });

  test("no layer answers -> no assignment; null-safe", () => {
    expect(mergeAssignments(["STOCK-99"], none, new Map(), new Map(), new Set(), new Set())).toEqual([]);
    expect(mergeAssignments(undefined as never, none, new Map(), new Map(), new Set(), new Set())).toEqual([]);
  });
});

describe("openSkusOf (only units still to receive may fall back to the bought-for SO)", () => {
  test("open qty on a live PO; nothing on a fully received line or a cancelled PO", () => {
    const lines = [
      { item_code: "BF-15", qty: 2, received_qty: 1 },
      { item_code: "MAT-7", qty: 1, received_qty: 1 },
    ];
    expect([...openSkusOf("PARTIALLY_RECEIVED", lines)]).toEqual(["BF-15"]);
    expect([...openSkusOf("CANCELLED", lines)]).toEqual([]);
  });
});

/* ── summarizeOrigins (PR-3): `provenanceSos` rolls up beside `assignedSos` ──
   Parallel and additive: the existing assignedSos / sourceLinked rollup is
   untouched; provenanceSos is the distinct stored-origin SOs across SKUs. */
describe("summarizeOrigins carries provenanceSos without moving assignedSos/sourceLinked", () => {
  const a = (soDocNo: string, locked: boolean): OriginAssignment => ({ soDocNo, deliveryDate: "2026-08-01", locked });
  const origin = (itemCode: string, assignments: OriginAssignment[], provenance: OriginAssignment[], storedLink = false): SkuOrigin =>
    ({ itemCode, assignments, storedLink, provenance });

  test("dedupes stored-origin SOs across SKUs into provenanceSos", () => {
    const s = summarizeOrigins([
      origin("BF-15", [a("SO-FLOAT", false)], [a("SO-BOUGHT", true)], true),
      origin("MAT-7", [a("SO-FLOAT", false)], [a("SO-BOUGHT", true), a("SO-OTHER", true)], true),
    ]);
    expect(s.assignedSos.map((x) => x.soDocNo)).toEqual(["SO-FLOAT"]);
    expect(s.sourceLinked).toBe(true);
    expect(s.provenanceSos.map((x) => x.soDocNo)).toEqual(["SO-BOUGHT", "SO-OTHER"]);
  });

  test("empty provenanceSos when no SKU has stored origin; assignedSos unchanged", () => {
    const s = summarizeOrigins([origin("BF-15", [a("SO-FLOAT", false)], [])]);
    expect(s.assignedSos.map((x) => x.soDocNo)).toEqual(["SO-FLOAT"]);
    expect(s.provenanceSos).toEqual([]);
    expect(s.sourceLinked).toBe(false);
  });

  test("null-safe when provenance is absent on an older-shaped origin", () => {
    const s = summarizeOrigins([
      { itemCode: "BF-15", assignments: [a("SO-X", true)], storedLink: false } as SkuOrigin,
    ]);
    expect(s.provenanceSos).toEqual([]);
    expect(s.assignedSos.map((x) => x.soDocNo)).toEqual(["SO-X"]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SO↔PO SYMMETRY — the owner's "一致且相互互通" requirement. mrpLineCoverage (the
// SO detail's Assigned-PO) and mrpReverseCoverage (the PO detail's floating
// Assigned-SO) are the two directions of the SAME single computeMrp allocation.
// If the SO says "covered by PO-Y", the PO must say "assigned to SO-X" — same
// allocation, same delivery date.
// ─────────────────────────────────────────────────────────────────────────────
describe("SO↔PO symmetry (mrpLineCoverage is the exact reverse of mrpReverseCoverage)", () => {
  const line = (over: Partial<MrpLine>): MrpLine => ({
    soItemId: "soitem-1",
    soDocNo: "SO-X",
    debtorName: "ACME",
    customerState: null,
    soDate: null,
    deliveryDate: "2026-08-15",
    processingDate: null,
    orderByDate: null,
    qty: 3,
    source: "po",
    poNumber: "PO-Y",
    poEta: "2026-08-10",
    shortageQty: 0,
    poSupplierId: null,
    poSupplierName: null,
    ...over,
  });
  const sku = (lines: MrpLine[]): MrpSku => ({
    warehouseId: "wh-1",
    warehouseCode: "KL",
    warehouseName: "KL Main",
    itemCode: "BF-15",
    variantKey: "",
    variantLabel: null,
    description: null,
    category: "BEDFRAME",
    qtyNeeded: 3,
    stock: 0,
    poOutstanding: 3,
    shortage: 0,
    mainSupplierCode: null,
    mainSupplierName: null,
    suppliers: [],
    lines,
  });
  const result = (skus: MrpSku[]): MrpResult => ({
    asOf: "now",
    categories: [],
    warehouses: [],
    skus,
    sofaSets: [],
    totals: { skuCount: skus.length, shortageSkuCount: 0, shortageUnits: 0, sofaSetCount: 0, sofaSetShortageCount: 0 },
  });

  test("SO says PO-Y ⇒ PO-Y says SO-X, with the SAME delivery date", () => {
    const r = result([sku([line({})])]);
    // SO side: soitem-1 is covered by PO-Y.
    const fwd = mrpLineCoverage(r);
    expect(fwd.get("soitem-1")).toEqual({ source: "po", po: "PO-Y", eta: "2026-08-10" });
    // PO side: PO-Y is assigned to SO-X (soitem-1), same delivery date.
    const rev = mrpReverseCoverage(r).get("PO-Y") ?? [];
    expect(rev).toHaveLength(1);
    expect(rev[0].soItemId).toBe("soitem-1");
    expect(rev[0].soDocNo).toBe("SO-X");
    expect(rev[0].deliveryDate).toBe("2026-08-15");
    // Symmetry, stated as one assertion: every PO-covered SO line in the forward
    // map appears under its PO in the reverse map, and vice-versa.
    const fwdPoLines = [...fwd.entries()].filter(([, v]) => v.source === "po" && v.po);
    for (const [soItemId, v] of fwdPoLines) {
      const revForPo = mrpReverseCoverage(r).get(v.po as string) ?? [];
      expect(revForPo.some((x) => x.soItemId === soItemId)).toBe(true);
    }
  });

  test("a stock-covered SO line is on NEITHER side (no PO to assign)", () => {
    const r = result([sku([line({ soItemId: "soitem-2", source: "stock", poNumber: null, poEta: null })])]);
    expect(mrpLineCoverage(r).get("soitem-2")).toEqual({ source: "stock", po: null, eta: null });
    // No PO number ⇒ nothing in the reverse map.
    expect([...mrpReverseCoverage(r).keys()]).toEqual([]);
  });
});

// PO 2990-PO-2612-057 (prod, read 21 Dec): its two lines link (so_item_id) to
// SO-055; its header note says "Transfer from Sales Order: 2990-SO-2612-024".
// The line link is the stored truth, so the note must not add SO-024 as a
// candidate. Before the fix, po-so-coverage.ts added the note's SOs
// unconditionally, so the provenance listed SO-024 as a linked source too.
describe("candidateDocsForPo — line link beats the header note", () => {
  test("a PO whose lines link to SO-055 keeps only SO-055 when the note names SO-024", () => {
    expect([...candidateDocsForPo(new Set(["2990-SO-2612-055"]), ["2990-SO-2612-024"])])
      .toEqual(["2990-SO-2612-055"]);
  });

  test("a PO with no linked line falls back to the SOs named in its note", () => {
    expect([...candidateDocsForPo(new Set(), ["2990-SO-2612-024"])])
      .toEqual(["2990-SO-2612-024"]);
  });

  test("a PO whose line and note agree on the same SO lists that SO once", () => {
    expect([...candidateDocsForPo(new Set(["2990-SO-2612-055"]), ["2990-SO-2612-055"])])
      .toEqual(["2990-SO-2612-055"]);
  });
});
