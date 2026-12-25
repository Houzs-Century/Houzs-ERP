import { describe, expect, it } from "vitest";
import { DO_ITEMS, DO_JOBS, SO_LINES, isRealDate, parseIncoming, stockOf, toItem, toJob } from "./deliveries";

const row = (over: Record<string, unknown> = {}) => ({
  key: "do-1", so_doc_no: "SO-1", do_number: "DO-1", debtor_name: "Tan", address1: "1 Jalan A", address2: null, city: "Klang",
  state: "Selangor", postcode: "41000", phone: "0123", customer_date: "2026-12-20", planned_date: null,
  sales_exemption_expiry: "2026-12-30", ac_expiry: null, balance_sen: "12345", status: "confirmed", do_date: "2026-12-16",
  lorry: "VAA 1", driver: "Ali", helper_1: "Abu", helper_2: null, departed_at: null, arrived_at: null, delivered_at: null, proof: false,
  ...over,
});

describe("3PL deliveries", () => {
  it("reads a Delivery Order row the way the page shows it", () => {
    const j = toJob(row());
    expect(j.doNo).toBe("DO-1");
    expect(j.address).toBe("1 Jalan A, 41000 Klang, Selangor");
    expect(j.balanceSen).toBe(12345);
    expect(j.helpers).toEqual(["Abu"]);
    expect(j.done).toBe(false);
    expect(j.exemptionDate).toBe("2026-12-20");
  });

  it("takes the AutoCount expiry when the order has no date of its own", () => {
    expect(toJob(row({ customer_date: null, sales_exemption_expiry: null, ac_expiry: "2027-01-05" })).exemptionDate).toBe("2027-01-05");
  });

  it("counts signed, delivered and invoiced orders as delivered", () => {
    for (const s of ["SIGNED", "delivered", "INVOICED"]) expect(toJob(row({ status: s })).done).toBe(true);
    expect(toJob(row({ status: "DISPATCHED" })).done).toBe(false);
  });

  it("reads stock, incoming POs and their earliest ETA", () => {
    expect(stockOf("ready")).toBe("READY");
    expect(stockOf("PARTIAL")).toBe("PARTIAL");
    expect(stockOf(null)).toBe("PENDING");
    expect(parseIncoming("not json")).toEqual([]);
    const item = toItem({
      item_code: "M1", description: "Mattress", qty: "2", item_group: "Mattress", variants: null, stock_status: "PENDING",
      incoming: JSON.stringify([{ po: "PO-2", eta: "2026-12-28" }, { po: "PO-1", eta: "2026-12-22" }, { po: "PO-3", eta: null }]),
    });
    expect(item.qty).toBe(2);
    expect(item.poEta).toBe("2026-12-22");
    expect(item.incoming).toHaveLength(3);
  });

  it("accepts only real calendar dates", () => {
    expect(isRealDate("2026-12-31")).toBe(true);
    expect(isRealDate("2026-02-30")).toBe(false);
    expect(isRealDate("31/12/2026")).toBe(false);
  });

  it("binds the 3PL's own company on every statement and reads no price or cost", () => {
    for (const text of [DO_JOBS, DO_ITEMS, SO_LINES]) {
      expect(text).toMatch(/company_id = \$2/);
      expect(text).not.toMatch(/price|cost|margin|unit_price/i);
    }
    expect(DO_JOBS).toMatch(/threepl_company_id = \$1::uuid/);
  });
});
