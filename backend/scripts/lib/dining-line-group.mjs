/** Owner 2026-12-07: every Houzs dining line binds SO -> PO and is never
 *  given to another order, and every SKU whose code or name says DINING moves
 *  into the DINING category. The allocator decides binding from the line's
 *  item_group (isHardBoundLine), and every write stamps item_group from the
 *  SKU's category (docs/bugs/0514). These helpers decide what moves. */

export const DINING_CATEGORY = "DINING";
export const DINING_GROUP = "dining";

/** Categories a DINING-named SKU is not moved out of without the owner
 *  naming it: a service line moved to DINING would wait for a PO. */
export const HELD_BACK_CATEGORIES = new Set(["SERVICE"]);

/** Words that suggest a product is dining furniture without saying DINING.
 *  A hint for the owner's review list only: nothing moves on it. */
export const DINING_HINT = /\b(TABLE|TABLETOP|CHAIRS?|BENCH|STOOLS?|BUFFET|SIDEBOARD|MARBLE|SINTERED)\b/i;

const up = (s) => String(s ?? "").trim().toUpperCase();

/** The words of `text` that DINING_HINT matches, upper-cased and unique. */
export function diningHints(text) {
  const out = new Set();
  const re = new RegExp(DINING_HINT.source, "gi");
  for (const m of String(text ?? "").matchAll(re)) out.add(m[1].toUpperCase());
  return [...out];
}

/** Does the SKU's code or name, or its model's code or name, say DINING? */
export function saysDining(p) {
  return [p.code, p.name, p.model_code, p.model_name].some((s) => /dining/i.test(String(s ?? "")));
}

/**
 * PURE. Which products move to DINING, following the category-swap rule: a
 * SKU that belongs to a model moves only with its model, and the model takes
 * every one of its SKUs. `products` rows carry id, code, name, category,
 * model_id, model_code, model_name, model_category (one company).
 * `takenModelCodes` holds upper-cased model codes that already have a DINING
 * model in the company (the (company, model_code, category) unique index).
 */
export function planProductMoves(products, takenModelCodes) {
  const named = products.filter((p) => saysDining(p) && up(p.category) !== DINING_CATEGORY);
  const heldBack = named.filter((p) => HELD_BACK_CATEGORIES.has(up(p.category)));
  const moving = named.filter((p) => !HELD_BACK_CATEGORIES.has(up(p.category)));
  const modelIds = new Set(moving.filter((p) => p.model_id).map((p) => p.model_id));
  const refusedModels = [];
  const models = [];
  for (const id of modelIds) {
    const skus = products.filter((p) => p.model_id === id);
    const head = skus[0];
    const row = { model_id: id, model_code: head.model_code, model_name: head.model_name, from: head.model_category, skus };
    if (up(head.model_category) !== DINING_CATEGORY && takenModelCodes.has(up(head.model_code))) refusedModels.push(row);
    else models.push(row);
  }
  const loose = moving.filter((p) => !p.model_id);
  const ridesWithModel = models.flatMap((m) => m.skus).filter((p) => !saysDining(p) && up(p.category) !== DINING_CATEGORY);
  return { models, loose, heldBack, refusedModels, ridesWithModel };
}

/** PURE. The open sales lines whose SKU is DINING in the product master but
 *  whose item_group is anything other than `dining`. `categoryByCode` maps an
 *  upper-cased trimmed item code to the product's category for the SAME
 *  company. A code missing from the master is never restamped. */
export function linesToRestamp(lines, categoryByCode) {
  return lines.filter((l) => {
    const cat = up(categoryByCode.get(up(l.item_code)));
    return cat === DINING_CATEGORY && String(l.item_group ?? "").trim().toLowerCase() !== DINING_GROUP;
  });
}

/** PURE. What binding does to a restamped company-1 line: one holding pooled
 *  stock (READY / PARTIAL) with no received units on a linked PO line loses
 *  that stock when the allocator next runs. */
export function flipRisk(line) {
  const st = up(line.stock_status);
  const holds = st === "READY" || st === "PARTIAL";
  const received = Number(line.po_received ?? 0);
  if (!holds) return "no-stock-held";
  if (received >= Number(line.qty ?? 0) && received > 0) return "covered-by-own-po";
  if (received > 0) return "part-covered-by-own-po";
  return "loses-pooled-stock";
}
