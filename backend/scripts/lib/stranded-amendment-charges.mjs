// The pure part of place-stranded-amendment-charges.mjs: which order lines are
// stranded charges, and the plan's id. Tested by
// backend/tests/strandedAmendmentCharges.test.mjs.
import { createHash } from 'node:crypto';

/** The order's live charge lines that no line of a live Delivery Order carries.
 *  `isCharge` is the app's own test (shared/service-sku isServiceLine). */
export function strandedChargeLines(soLines, carriedSoItemIds, isCharge) {
  const carried = new Set([...carriedSoItemIds].map(String));
  return soLines.filter((l) => l.cancelled !== true && isCharge(l) && !carried.has(String(l.id)));
}

/** A short id for what a plan places, so an apply refuses a selection that changed. */
export function planId(placements) {
  const key = placements.map((p) => `${p.docNo}|${p.soItemId}|${p.doId}`).sort().join('\n');
  return createHash('sha256').update(key).digest('hex').slice(0, 12);
}
