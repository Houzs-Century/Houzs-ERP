import { describe, expect, it } from "vitest";
import { matchRoute, type CatalogRoute } from "./mcp-route-catalog";
import { listChanges, NO_ROW, ROW_GONE, sameStored } from "./mcp-list-diff";
import { changeLines, droppedRows, staleFields, staleFingerprint } from "./mcp-route-writes";

const routeOf = (method: string, path: string): CatalogRoute => {
  const hit = matchRoute(method, path);
  if (!hit) throw new Error(`${method} ${path} is not catalogued`);
  return hit.route;
};

describe("what changed inside a list, one value per line (Hookka #1830, #1840)", () => {
  it("names the row, the field, the added row and the removed row", () => {
    const before = [{ item_code: "A", qty: 1 }, { item_code: "B", qty: 2 }];
    const after = [{ itemCode: "A", qty: 5 }, { itemCode: "C", qty: 1 }];
    expect(listChanges("items", before, after, { match: { itemCode: "item_code" } })).toEqual([
      { field: "items > A > qty", before: 1, after: 5 },
      { field: "items > C", before: NO_ROW, after: { itemCode: "C", qty: 1 } },
      { field: "items > B", before: { item_code: "B", qty: 2 }, after: ROW_GONE },
    ]);
  });

  it("two plain values are not a list; 10.00 is 10; the same list says so", () => {
    expect(listChanges("qty", 1, 2)).toBeNull();
    expect(sameStored("10.00", 10)).toBe(true);
    expect(listChanges("items", [{ code: "A", qty: "10.00" }], [{ code: "A", qty: 10 }])).toEqual([{ field: "items", before: "as now", after: "no change" }]);
  });

  it("an add-only list never claims rows are removed", () => {
    expect(listChanges("items", [{ code: "A" }], [{ code: "B" }], { addOnly: true })).toEqual([{ field: "items > B", before: NO_ROW, after: { code: "B" } }]);
  });
});

describe("documents whose lines the ERP replaces whole", () => {
  const pv = routeOf("PATCH", "/api/scm/payment-vouchers/pv1");
  const before = { paymentVoucher: { id: "pv1" }, lines: [{ debit_account_code: "5000", description: "Rent", amount_sen: 100, project_id: 7 }, { debit_account_code: "5100", description: "Water", amount_sen: 50, project_id: null }] };
  const line = (over: Record<string, unknown> = {}) => ({ debitAccountCode: "5000", description: "Rent", amountSen: 100, projectId: 7, ...over });
  const water = { debitAccountCode: "5100", description: "Water", amountSen: 50, projectId: null };

  it("a corrected line or an added line passes, fewer lines are refused", () => {
    expect(droppedRows(pv, before, { lines: [line({ amountSen: 120 }), water] })).toBeNull();
    expect(droppedRows(pv, before, { lines: [line(), water, line({ description: "Extra" })] })).toBeNull();
    expect(droppedRows(pv, before, { lines: [line()] })).toMatch(/lines would drop 1 of 2/);
  });

  it("a line sent without one of its fields is refused, because the ERP would clear that field", () => {
    const { projectId: _p, ...short } = line();
    expect(droppedRows(pv, before, { lines: [short, water] })).toMatch(/lines row 1 must carry every field.*projectId/);
  });

  it("a list kept under another name on the record is compared and guarded under that name", () => {
    const st = routeOf("PATCH", "/api/scm/stock-transfers/t1");
    const doc = { transfer: { id: "t1" }, lines: [{ item_code: "ZZTEST", product_name: "Z", variant_key: "", qty: 1, notes: null, rack_id: null }] };
    const body = { items: [{ itemCode: "ZZTEST", productName: "Z", variantKey: "", qty: 3, notes: null, rackId: null }] };
    expect(droppedRows(st, doc, body)).toBeNull();
    expect(changeLines(doc, body, st)).toEqual(["items > ZZTEST > qty: 1 -> 3"]);
    const moved = { ...doc, lines: [{ ...doc.lines[0], qty: 2 }] };
    expect(staleFields(staleFingerprint(doc, body, st), staleFingerprint(moved, body, st))).toEqual(["items"]);
  });
});
