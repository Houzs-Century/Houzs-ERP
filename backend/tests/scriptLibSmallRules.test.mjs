import { test } from "vitest";
import assert from "node:assert/strict";
import { bookCurrency, currencyTally, sawCurrencyColumn } from "../scripts/lib/ac-currency.mjs";
import { mapSpecial } from "../scripts/lib/bedframe-special-map.mjs";
import { lf, sameIgnoringEol } from "../scripts/lib/eol.mjs";
import { bucketKey, classifyStockLines, onHandByBucket, stalenessBracket } from "../scripts/lib/so-stock-staleness.mjs";
import { lotsAboveBalance, totalsByWarehouseItem, totalsDiffer } from "../scripts/lib/stock-lots-above-balance.mjs";

test("a document keeps the currency the book states, and MYR when it states none", () => {
  assert.equal(bookCurrency({ CurrencyCode: " cny " }), "CNY");
  assert.equal(bookCurrency({ currency: "usd" }), "USD");
  assert.equal(bookCurrency({ CurrencyCode: "" }), "MYR");
  assert.equal(bookCurrency(null), "MYR");
  assert.equal(sawCurrencyColumn({ CurrencyCode: " " }), false);
  assert.equal(sawCurrencyColumn(null), false);
  const { tally, copied, defaulted } = currencyTally([{ CurrencyCode: "CNY" }, { CurrencyCode: "MYR" }, {}]);
  assert.deepEqual([...tally], [["CNY", 1], ["MYR", 2]]);
  assert.deepEqual([copied, defaulted], [2, 1]);
});

test("a bedframe phrase becomes the options it means", () => {
  for (const [phrase, codes] of [
    ["", []],
    ["fully cover", ["HB Fully Cover"]],
    ["HB + Divan fully cover", ["HB Fully Cover", "Divan Full Cover"]],
    ["divan top cover", ["Divan Top Fully Cover"]],
    ["HB staright, no side panel", ["HB Straight", "No Side Panel"]],
    ["headboard flip on wall", ["HB Fully Cover"]],
    ["left drawer / right drawer", ["Left Drawer", "Right Drawer"]],
    ["deliver after 5pm", []],
  ]) assert.deepEqual(mapSpecial(phrase), codes, phrase);
});

test("line endings alone never make two generated files differ", () => {
  assert.equal(sameIgnoringEol("a\r\nb\r\n", "a\nb\n"), true);
  assert.equal(sameIgnoringEol("a\n", "b\n"), false);
  assert.equal(lf(null), null);
});

const rules = {
  isServiceLine: (l) => l.itemGroup === "SERVICE",
  isTerminalStatus: (l) => l.status === "CANCELLED",
  variantKeyOf: (l) => l.vk ?? "",
  processedOf: (l) => l.processed,
};
const line = (over) => ({ item_code: "BED", item_group: "BEDFRAME", warehouse_id: "W1", stock_status: "PENDING", processed: "2026-01-01", qty: 1, ...over });

test("a waiting line is counted under the first reason that explains it", () => {
  const got = classifyStockLines(
    [line({ status: "CANCELLED" }), line({ item_group: "SERVICE" }), line({ item_group: "Sofa set" }), line({ stock_status: "ready" }), line({ processed: null }), line({ item_code: null }), line({ vk: "RED" })],
    rules,
  );
  assert.deepEqual([got.terminal, got.service, got.sofa, got.ready, got.gated], [1, 1, 1, 1, 1]);
  assert.deepEqual(got.candidates.map((c) => c.bucket), [bucketKey("W1", "BED", "RED")]);
  assert.throws(() => classifyStockLines([], { ...rules, processedOf: undefined }), /processedOf is required/);
});

test("stock that covers each waiting line is stale; stock that covers some is only a maybe", () => {
  const onHand = onHandByBucket([
    { warehouse_id: "W1", item_code: "BED", variant_key: null, qty: "3" },
    { warehouse_id: "W1", item_code: "BED", variant_key: "", qty: -1 },
    { warehouse_id: null, item_code: "DESK", variant_key: "", qty: 1 },
  ]);
  const { candidates } = classifyStockLines([line({}), line({}), line({ item_code: "DESK", warehouse_id: null }), line({ item_code: "DESK", warehouse_id: null }), line({ item_code: "NONE" })], rules);
  const { upper, lower } = stalenessBracket(candidates, onHand);
  assert.deepEqual(upper.map((c) => c.item_code), ["BED", "BED", "DESK", "DESK"]);
  assert.deepEqual(lower.map((c) => c.item_code), ["BED", "BED"]);
});

test("re-keying stock must leave each warehouse and item total as it was", async () => {
  const asked = [];
  const client = (rows) => ({ unsafe: async (sql, args) => (asked.push([sql, args]), rows) });
  const before = await totalsByWarehouseItem(client([{ w: "W1", i: "BED", q: "5" }, { w: "W2", i: "BED", q: "0" }]), 2);
  assert.deepEqual(totalsDiffer(before, new Map([["W1|BED", 5]])), []);
  assert.deepEqual(totalsDiffer(before, new Map([["W1|BED", 4], ["W3|BED", 1]])), ["W1|BED", "W3|BED"]);
  assert.deepEqual(await lotsAboveBalance(client([{ positions: 9, above: 2, units: 3 }]), 1), { positions: 9, above: 2, units: 3 });
  assert.deepEqual(asked.map(([, args]) => args), [[2], [1]]);
  for (const [sql] of asked) assert.match(sql, /company_id = \$1/);
});
