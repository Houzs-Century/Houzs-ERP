// ---------------------------------------------------------------------------
// sofa-variant-drift — decide, from two variant-key STRINGS alone, whether a
// company-1 sofa Sales-Order line's demand key has drifted from the stock it
// was received against by COSMETIC noise only, and if so what the SO line's
// `variants` should become so the two match exactly.
//
// THE DEFECT IT ANSWERS (docs/bugs/0722 class, the PRE-DELIVERY sibling of
// apply-do-leg-default-stock.mjs). MRP matches outstanding sofa demand to
// on-hand stock by EXACT (warehouse_id, item_code, variant_key); company 1 is
// deliberately on exact-match (#5617 kept "company 1 unchanged"). Two cosmetic
// drifts make a sofa that is already received and sitting in the warehouse read
// SHORT on the MRP, which steers purchasing into buying it a second time:
//   1. INVENTED "Default" leg. SoLineCard's heal seeds a blank sofa Leg Height
//      with "Default" (owner 2026-07-13, so the SALES ORDER never shows a blank
//      field), and computeVariantKey emits `legheight=default` — which the lot
//      never carries. So demand = `…|legheight=default`, lot = `…` (no leg).
//   2. STRAY inch-mark seat height. A line stored seatHeight `28"` while the
//      model's real option is `28` (9050's options are 24/26/28/30/32/35, no
//      marks) and the lot is `seatheight=28`.
//
// WHY STRINGS, NOT A RECOMPUTE. Like do-leg-default-repair-plan.mjs this module
// is PURE and works on the variant-key TEXT the caller already computed. It
// imports nothing, so every refusal below is a unit test, not a hope. The
// caller (the apply script, under tsx) recomputes computeVariantKey on the
// repaired object and re-asserts equality before and after writing — this
// module decides SCOPE, the real builder has the last word.
//
// WHY ALIGNING TO THE LOT IS NOT A GUESS. The candidate lot is the order's OWN
// received stock, reached through the line's own PO (so_item_id → PO →
// batch_no). The goods that physically exist for this customer are whatever the
// lot says; aligning the paperwork to the goods it will be fulfilled by is the
// same move apply-do-leg-default-stock.mjs makes ("align the line to the lot").
// It never touches a price or cost column, so a corrected seat that now matches
// a priced option changes no money that was already quoted.
//
// WHY IT REFUSES RATHER THAN GUESSES. When the two keys differ by anything that
// is NOT pure cosmetic noise — 28 vs 30, "Default" vs "No Leg", a 27" the stock
// does not share — the lines are a FINDING, not a repair. Picking one would be a
// guess wearing the clothes of a repair. Refuse, print, move on.
// ---------------------------------------------------------------------------

/** The height axes whose VALUE may legitimately carry an inch-mark. A blanket
 *  strip of `"` is wrong: `special=seat behind extend 4"` carries one on
 *  purpose, so only these segments are ever de-marked. */
const HEIGHT_SLUGS = new Set(["seatheight", "legheight", "gap", "divanheight", "totalheight"]);

/** The canonical variant-object key for each key slug, plus the POS-vocabulary
 *  aliases computeVariantKey folds onto it (variant-key.ts: seatHeight ← depth,
 *  legHeight ← sofaLegHeight). An edit writes the canonical key and clears the
 *  aliases so a stale alias cannot shadow the corrected value. */
const SLUG_TO_KEYS = {
  seatheight: { canonical: "seatHeight", aliases: ["depth", "seatSize"] },
  legheight: { canonical: "legHeight", aliases: ["sofaLegHeight"] },
  gap: { canonical: "gap", aliases: [] },
  divanheight: { canonical: "divanHeight", aliases: [] },
  totalheight: { canonical: "totalHeight", aliases: [] },
};

/** The invented segment a sofa lot never carries (docs/bugs/0722). */
const LEG_DEFAULT_FRAGMENT = "legheight=default";

/** ASCII `"` and the typographic double-prime `″` — both mean inches.
 *  computeVariantKey already folds `″` onto `"`, so a stored key only ever
 *  holds ASCII; both are stripped here so the function is correct on either. */
const stripInch = (v) => String(v ?? "").replace(/["″]/g, "").trim();

/** Split a variant key into an ordered [slug, value] list. A segment with no
 *  `=` keeps its whole text as the slug and an empty value. */
function segmentsOf(key) {
  const out = [];
  for (const seg of String(key ?? "").split("|")) {
    if (seg === "") continue;
    const i = seg.indexOf("=");
    out.push(i < 0 ? [seg, ""] : [seg.slice(0, i), seg.slice(i + 1)]);
  }
  return out;
}

const mapOf = (key) => new Map(segmentsOf(key));

/** The key with the two cosmetic drifts normalised away, as a SORTED segment
 *  list joined by `|`: drop an invented `legheight=default`, strip inch-marks
 *  from height values, drop a height that strips to empty. Sorted so the
 *  comparison is order-insensitive (both inputs come from computeVariantKey, so
 *  order already agrees, but sorting removes that as an assumption). */
export function canonicalKey(key) {
  const out = [];
  for (const [slug, val] of segmentsOf(key)) {
    const lower = `${slug}=${val}`.toLowerCase();
    if (lower === LEG_DEFAULT_FRAGMENT) continue;
    if (HEIGHT_SLUGS.has(slug)) {
      const v = stripInch(val);
      if (v === "") continue;
      out.push(`${slug}=${v}`);
    } else {
      out.push(`${slug}=${val}`);
    }
  }
  return out.sort().join("|");
}

/** True when the two keys are the SAME physical spec once the cosmetic drifts
 *  are normalised away — the only case this tool will touch. */
export function keysCosmeticallyEqual(a, b) {
  return canonicalKey(a) === canonicalKey(b);
}

/**
 * Classify one (demand key, lot key) pair.
 *   { verdict: 'AGREE' }                         already equal — nothing to do.
 *   { verdict: 'REPAIR', edits:[{slug,op,value}] } cosmetic-only; edits make the
 *                                                demand object's key equal the lot.
 *   { verdict: 'REFUSE', reason }                a real difference — a finding.
 *
 * `op` is 'remove' (demand carries a segment the lot does not, and it is the
 * droppable invented leg) or 'set' (align a height value to the lot's).
 */
export function classifyDrift(demandKey, lotKey) {
  if (demandKey === lotKey) return { verdict: "AGREE" };
  if (!keysCosmeticallyEqual(demandKey, lotKey)) {
    return { verdict: "REFUSE", reason: "KEYS_DIFFER" };
  }
  const d = mapOf(demandKey);
  const l = mapOf(lotKey);
  const slugs = new Set([...d.keys(), ...l.keys()].filter((s) => HEIGHT_SLUGS.has(s)));
  const edits = [];
  for (const slug of slugs) {
    const dv = d.get(slug);
    const lv = l.get(slug);
    if (dv === lv) continue;
    if (lv === undefined) {
      // Demand has a height the lot does not. Cosmetic-equality already proved
      // it strips to empty (the invented `legheight=default`), so dropping it is
      // the alignment, not a guess.
      edits.push({ slug, op: "remove" });
    } else {
      // Both present and differ only by an inch-mark (or the lot has it and the
      // demand does not) — set the demand to the lot's exact value.
      edits.push({ slug, op: "set", value: lv });
    }
  }
  // Cosmetic-equal but no height edit found means the only difference was a
  // non-height segment, which this tool does not rewrite. Refuse rather than
  // claim a no-op repair.
  if (edits.length === 0) return { verdict: "REFUSE", reason: "NO_HEIGHT_EDIT" };
  return { verdict: "REPAIR", edits };
}

/**
 * Apply a REPAIR verdict's edits to a line's `variants` object, returning a new
 * object (the input is not mutated). Removing/setting a slug also clears its
 * POS-vocabulary aliases so computeVariantKey cannot read a stale one. The
 * caller recomputes the key on the result and asserts it equals the lot key
 * before writing — this function never decides, it only edits.
 */
export function repairVariants(variants, edits) {
  const v = { ...(variants ?? {}) };
  for (const e of edits) {
    const keys = SLUG_TO_KEYS[e.slug];
    if (!keys) continue;
    delete v[keys.canonical];
    for (const a of keys.aliases) delete v[a];
    if (e.op === "set") v[keys.canonical] = e.value;
  }
  return v;
}

export { HEIGHT_SLUGS, LEG_DEFAULT_FRAGMENT };
