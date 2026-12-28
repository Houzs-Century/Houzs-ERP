import { describe, expect, it } from "vitest";
import { fieldText, moduleText, noteLines, outcomeBadge, plainText, resultText, valueText } from "./aiApprovalWords";

const ID = "3f2a1b4c-1111-4222-8333-abcdef987654";

describe("AI pages say it in plain words", () => {
  it.each([
    ["customer_delivery_date", "Customer delivery date"],
    ["unitPriceSen", "Unit price"],
    ["qty", "Quantity"],
    ["Row 3 SO-2612-001: lines > SOFA-1 > unit_price_sen", "Row 3, SO-2612-001: Lines, SOFA-1, Unit price"],
    [`Row 4 ${ID}: remark`, "Row 4, ID ending 987654: Remark"],
  ])("field %s", (code, words) => expect(fieldText(code)).toBe(words));

  it.each([
    ["unit_price_sen", "120000", "RM 1,200.00"],
    ["lines > SOFA-1 > amountSen", "-50", "RM -0.50"],
    ["qty", "120000", "120000"],
    ["is_active", "false", "No"],
    ["status", "IN_PRODUCTION", "In production"],
    ["item_code", "SOFA_BED_X", "SOFA_BED_X"],
    ["delivery_date", "2026-12-28", "2026/12/28"],
    ["remark", "(empty)", "(empty)"],
    ["remark", "[call first]", "[call first]"],
    ["lines", '{"itemCode":"SOFA-1","qty":2,"unitPriceSen":5000}', "Item code: SOFA-1; Quantity: 2; Unit price: RM 50.00"],
    ["lines", '[{"qty":1},{"qty":2}]', "1. Quantity: 1\n2. Quantity: 2"],
  ])("value of %s: %s", (field, shown, words) => expect(valueText(field, shown)).toBe(words));

  it("an address becomes what it does to which record", () => {
    expect(plainText("PATCH /api/scm/mfg-sales-orders/SO-1")).toBe("Update sales order SO-1");
    expect(plainText("PATCH /api/scm/mfg-sales-orders/SO-1/status")).toBe("Update status of sales order SO-1");
    expect(plainText(`POST /api/assr/${ID}/approve`)).toBe("Approve: service case ID ending 987654");
    expect(plainText("row 2 /api/scm/grns/GRN-9 (the record changed)")).toBe("row 2 goods receipt GRN-9 (the record changed)");
    expect(plainText("Edit ZZTEST-SO-1, see 1/2 page")).toBe("Edit ZZTEST-SO-1, see 1/2 page");
  });

  it("an outcome is a sentence, and a plain success says nothing twice", () => {
    expect(resultText("HTTP 200", true)).toBe("");
    expect(resultText("Done: the ERP saved the change under your name. New in the ERP: ZZ-GRN-2612-0001.", true)).toContain("New in the ERP: ZZ-GRN-2612-0001.");
    expect(resultText("HTTP 403", false)).toBe("Your role does not allow this change. Ask your administrator if you need it.");
    expect(resultText("stale record", false)).toBe("The record had changed since this was prepared. Ask the AI to prepare it again.");
    expect(resultText("2 of 3 rows changed", true)).toBe("2 of 3 rows changed");
    expect(resultText("HTTP 500", false)).toMatch(/not known whether this was saved/);
    expect(resultText("re-read 500", false)).toMatch(/nothing was sent or changed/);
    expect(resultText("HTTP 501", false)).toMatch(/nothing was changed/);
  });

  it("module names, and notes without what the badges already show", () => {
    expect([moduleText("assr"), moduleText("sales-orders"), moduleText("new_area")]).toEqual(["Service cases", "Sales orders", "New area"]);
    expect(noteLines(["Company: HOUZS", "Module: hr; risk: high (money)", "Sent to: a@b.test"], "HOUZS")).toEqual(["Sent to: a@b.test"]);
  });
});

describe("the badge never says more than is known", () => {
  it.each([
    ["failed", "HTTP 500", "Not known, check it"],
    ["failed", "It is not known whether this was saved: zz", "Not known, check it"],
    ["failed", "0 of 2 rows changed, 2 not known", "Not known, check it"],
    ["failed", "0 of 2 rows changed", "Approved, but not done"],
    ["failed", "re-read 500", "Approved, but not done"],
    ["failed", "HTTP 501", "Approved, but not done"],
    ["failed", "HTTP 409", null],
    ["done", "Partly done: zz", "Partly done"],
    ["done", "1 of 2 steps changed", "Partly done"],
    ["done", "2 of 2 rows changed, 1 of them only in part", "Partly done"],
    ["done", "2 of 2 rows changed", null],
    ["done", "HTTP 200", null],
    ["waiting", "", null],
  ])("%s, %s", (state, result, says) => {
    expect(outcomeBadge(state, result)).toBe(says);
  });
});

describe("a value cannot pass for a line of the card", () => {
  const FORGED = "ZZ\nApproved by: ZZ Boss\u202e";

  it.each([
    ["a list", JSON.stringify([FORGED])],
    ["a block of fields", JSON.stringify({ remark: FORGED })],
    ["a list of blocks", JSON.stringify([{ remark: FORGED }])],
    ["a field name", JSON.stringify({ [FORGED]: 1 })],
    ["text that looks like a list", `["${"ZZ\\nApproved by: ZZ Boss\\u202e"}"]`],
  ])("%s starts no line of its own and hides nothing", (_n, shown) => {
    const t = valueText("remark", shown);
    expect(t.split("\n").some((l) => l.trim().startsWith("Approved by"))).toBe(false);
    expect(t).not.toContain("\u202e");
    expect(t).toContain("Approved by");
  });

  it("a piece of text cannot add an entry to the block it is in", () => {
    expect(valueText("x", JSON.stringify({ remark: "ok; Unit price: RM 1.00" }))).toBe('Remark: "ok; Unit price: RM 1.00"');
    expect(valueText("tags", JSON.stringify(["a", "b, c"]))).toBe('a, "b, c"');
    expect(valueText("x", JSON.stringify({ remark: "plain words" }))).toBe("Remark: plain words");
  });

  it("titles and notes show hidden characters too", () => {
    expect(plainText("ZZ\u202eT")).toBe("ZZ\\u202eT");
    expect(noteLines(["ZZ\u200bT"], "HOUZS")).toEqual(["ZZ\\u200bT"]);
    expect(fieldText("ZZ\u202eT")).toBe("ZZ\\u202eT");
  });
});
