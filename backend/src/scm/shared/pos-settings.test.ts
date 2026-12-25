import { describe, expect, test } from "vitest";
import { normalizePosSettings, normalizePosSettingsGroup, posSettingsDefaults, receiptHeaderLines, receiptNoFormatProblem } from "./pos-settings";

describe("pos-settings", () => {
  test("defaults: cash OFF, every cashless method ON, SST 8% unticked, 58 mm, 15 min logout", () => {
    const d = posSettingsDefaults();
    expect(d.general.payment_methods).toEqual({ QR: true, CREDIT: true, DEBIT: true, EWALLET: true, CASH: false });
    expect(d.sst_receipt.sst_rate).toBe(8);
    expect(d.sst_receipt.sst_default_on).toBe(false);
    expect(d.sst_receipt.paper_width).toBe(58);
    expect(d.general.idle_logout_minutes).toBe(15);
    expect(d.general).not.toHaveProperty("alert_email");
    expect(d.general.alert_pending_days).toBe(3);
    expect(d.general.booth_brands).toEqual(["AKEMI Cash & Carry", "AKEMI FRAGRANCE"]);
    expect(normalizePosSettingsGroup("general", { booth_brands: ["ZANOTTI", 7] }).booth_brands).toEqual(["ZANOTTI", "7"]);
    expect(normalizePosSettingsGroup("general", { booth_brands: "AKEMI" }).booth_brands).toEqual(["AKEMI Cash & Carry", "AKEMI FRAGRANCE"]);
  });

  test("a stored document overrides same-typed keys only; junk and unknown keys fall back", () => {
    const g = normalizePosSettingsGroup("general", {
      idle_logout_minutes: 30,
      price_override: "OFF",
      payment_methods: { CASH: true, QR: "yes", BITCOIN: true },
      alert_email: "old@example.com",
      daily_summary_email: true,
      surprise: 1,
      pos_store_warehouse_id: "abc-uuid",
    });
    expect(g.idle_logout_minutes).toBe(30);
    expect(g.price_override).toBe("OFF");
    expect(g.payment_methods).toEqual({ QR: true, CREDIT: true, DEBIT: true, EWALLET: true, CASH: true });
    // A value stored or sent by an older screen is ignored, not an error.
    expect(g).not.toHaveProperty("alert_email");
    expect(g).not.toHaveProperty("daily_summary_email");
    expect((g as Record<string, unknown>).surprise).toBeUndefined();
    expect(g.pos_store_warehouse_id).toBe("abc-uuid");
    expect(normalizePosSettingsGroup("sst_receipt", "corrupt").paper_width).toBe(58);
    expect(normalizePosSettingsGroup("sst_receipt", { paper_width: 72 }).paper_width).toBe(58);
    expect(normalizePosSettingsGroup("sst_receipt", { paper_width: 80, header_lines: ["A", 2] }).header_lines).toEqual(["A", "2"]);
    expect(normalizePosSettings({}).printer_scanner.beep).toBe(true);
  });

  test("the receipt header fills the event name and drops blank lines", () => {
    expect(receiptHeaderLines({ header_lines: ["{event name}", "  ", "Booth A12"] }, "AEON Tebrau C&C")).toEqual(["AEON Tebrau C&C", "Booth A12"]);
  });

  test("a receipt no format must keep {TERM} and a running number (audit H3)", () => {
    expect(receiptNoFormatProblem("{TERM}-{000000}")).toBeNull();
    expect(receiptNoFormatProblem("HZ{TERM}/{0000}")).toBeNull();
    expect(receiptNoFormatProblem("{000000}")).toMatch(/\{TERM\}/);
    expect(receiptNoFormatProblem("{TERM}-SALE")).toMatch(/running number/);
  });

  test("a stored receipt no format without {TERM} reaches devices as the default", () => {
    expect(normalizePosSettingsGroup("general", { receipt_no_format: "{000000}" }).receipt_no_format).toBe("{TERM}-{000000}");
    expect(normalizePosSettingsGroup("general", { receipt_no_format: "HZ{TERM}/{0000}" }).receipt_no_format).toBe("HZ{TERM}/{0000}");
  });
});
