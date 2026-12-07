/** Owner 2026-12-07: every Houzs dining line binds SO -> PO and is never
 *  given to another order. The allocator decides binding from the line's
 *  item_group (isHardBoundLine), and every write stamps item_group from the
 *  SKU's category (docs/bugs/0514). Lines migrated from AutoCount before the
 *  DINING category existed still say `others`; these helpers pick them out. */

export const DINING_CATEGORY = "DINING";
export const DINING_GROUP = "dining";

/** Words that suggest a product filed under OTHERS is dining furniture. A
 *  hint for the owner's review list only: nothing is recategorised from it. */
export const DINING_HINT = /\b(DINING|TABLE|TABLETOP|CHAIRS?|BENCH|STOOLS?|BUFFET|SIDEBOARD|MARBLE|SINTERED)\b/i;

/** The words of `text` that DINING_HINT matches, upper-cased and unique. */
export function diningHints(text) {
  const out = new Set();
  const re = new RegExp(DINING_HINT.source, "gi");
  for (const m of String(text ?? "").matchAll(re)) out.add(m[1].toUpperCase());
  return [...out];
}

const norm = (s) => String(s ?? "").trim().toUpperCase();

/** PURE. The open sales lines whose SKU is DINING in the product master but
 *  whose item_group is anything other than `dining`. `categoryByCode` maps an
 *  upper-cased trimmed item code to the product's category for the SAME
 *  company. A code missing from the master is never restamped. */
export function linesToRestamp(lines, categoryByCode) {
  return lines.filter((l) => {
    const cat = norm(categoryByCode.get(norm(l.item_code)));
    return cat === DINING_CATEGORY && String(l.item_group ?? "").trim().toLowerCase() !== DINING_GROUP;
  });
}

/** PURE. Group restamp candidates by what they risk: a line holding pooled
 *  stock (READY / PARTIAL) with no received units on a linked PO line will
 *  lose that stock when the allocator next runs. */
export function flipRisk(line) {
  const st = norm(line.stock_status);
  const holds = st === "READY" || st === "PARTIAL";
  const received = Number(line.po_received ?? 0);
  if (!holds) return "no-stock-held";
  if (received >= Number(line.qty ?? 0) && received > 0) return "covered-by-own-po";
  if (received > 0) return "part-covered-by-own-po";
  return "loses-pooled-stock";
}
