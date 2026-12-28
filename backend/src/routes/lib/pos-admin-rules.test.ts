import { describe, expect, test } from "vitest";
import { catalogScopeSent, countByCategory, hasSellingPrice, isPosCashierPin, nextCode, parseImportRow, pickedCategories, posEventStatus } from "./pos-admin-rules";

describe("pos-admin-rules", () => {
  test("a save that leaves the pick-list setting out keeps it", () => {
    expect([undefined, "PICK", "ALL", null].map(catalogScopeSent)).toEqual([undefined, "PICK", "ALL", "ALL"]);
  });
  test("a PIN is 4 to 6 digits", () => {
    expect(isPosCashierPin("1234")).toBe(true);
    expect(isPosCashierPin("123456")).toBe(true);
    expect(isPosCashierPin("123")).toBe(false);
    expect(isPosCashierPin("1234567")).toBe(false);
    expect(isPosCashierPin("12a4")).toBe(false);
    expect(isPosCashierPin(1234)).toBe(false);
  });

  test("codes fill the first gap", () => {
    expect(nextCode("T", [])).toBe("T01");
    expect(nextCode("T", ["T01", "t02"])).toBe("T03");
    expect(nextCode("C", ["C01", "C03"])).toBe("C02");
  });

  test("event status follows the link and the dates", () => {
    expect(posEventStatus({ start_date: "2026-10-01", end_date: "2026-10-20" }, "2026-10-14")).toBe("ON GOING");
    expect(posEventStatus({ start_date: "2026-10-01", end_date: "2026-10-14" }, "2026-10-14")).toBe("ON GOING");
    expect(posEventStatus({ start_date: "2026-10-01", end_date: "2026-10-13" }, "2026-10-14")).toBe("DONE");
    expect(posEventStatus({ start_date: "2026-10-20", end_date: null }, "2026-10-14")).toBe("COMING");
    expect(posEventStatus({ start_date: null, end_date: null }, "2026-10-14")).toBe("ON GOING");
  });

  test("an import row maps the sheet's columns, RM to sen, % or RM discounts, and refuses what it cannot read", () => {
    const ok = parseImportRow({ "Item Code": "PL-01", Barcode: "9555123456789", UOM: "pc", "Price (RM)": "59.90", Cost: "20", "Discount Type": "%", "Discount Value": "10", FOC: "Y", "Max Manual Disc": "15", "Receipt Name": "Pillow Soft Extra Long Name Here", Active: "yes" });
    expect(ok).toEqual({
      ok: true, item_code: "PL-01", barcode: "9555123456789",
      fields: { uom: "PC", price_sen: 5990, cost_sen: 2000, preset_discount_type: "PCT", preset_discount_value: 10, foc_allowed: true, max_manual_disc_pct: 15, receipt_name: "Pillow Soft Extra Long N", active: true },
    });
    expect(parseImportRow({ item_code: "A", discount: "5" })).toMatchObject({ ok: true, fields: { preset_discount_type: "RM", preset_discount_value: 5 } });
    expect(parseImportRow({ Price: "10" })).toEqual({ ok: false, item_code: null, reason: "item code missing" });
    expect(parseImportRow({ "Item Code": "A", "Discount Type": "GOLD", "Discount Value": "5" })).toMatchObject({ ok: false, reason: 'discount type "GOLD" is not % or RM' });
    expect(parseImportRow({ "Item Code": "A", "Discount Type": "%", "Discount Value": "150" })).toMatchObject({ ok: false, reason: "discount above 100%" });
    expect(parseImportRow({ "Item Code": "A", Price: "-1" })).toMatchObject({ ok: false, reason: "price below zero" });
    expect(parseImportRow({ "Item Code": "A", Barcode: "x" })).toMatchObject({ ok: true, barcode: null });
  });
});

describe("add by category", () => {
  test("counts each product once, A-Z, no-category last", () => {
    const counts = countByCategory([
      { category: "SOFA", sell_price_sen: 100, pos_active: true },
      { category: "ACCESSORY", sell_price_sen: 100, pos_active: null },
      { category: "ACCESSORY", sell_price_sen: "0", pos_active: null },
      { category: "ACCESSORY", sell_price_sen: 100, pos_active: false },
      { category: null, sell_price_sen: 100, pos_active: null },
    ]);
    expect(counts.map((c) => c.category)).toEqual(["ACCESSORY", "SOFA", ""]);
    expect(counts[0]).toEqual({ category: "ACCESSORY", to_add: 1, active: 0, off: 1, no_price: 1 });
    expect(counts[1]).toEqual({ category: "SOFA", to_add: 0, active: 1, off: 0, no_price: 0 });
  });
  test("a selling price is a positive number, as a number or as text", () => {
    expect(hasSellingPrice({ sell_price_sen: "1500" })).toBe(true);
    expect(hasSellingPrice({ sell_price_sen: 0 })).toBe(false);
    expect(hasSellingPrice({ sell_price_sen: null })).toBe(false);
  });
  test("only code-shaped categories are picked, once each", () => {
    expect(pickedCategories(["ACCESSORY", "accessory", "ACCESSORY", "DIFFUSER", 3])).toEqual(["ACCESSORY", "DIFFUSER"]);
    expect(pickedCategories("ACCESSORY")).toEqual([]);
    expect(pickedCategories(undefined)).toEqual([]);
  });
});
