import type { MrpSku } from '../../vendor/scm/lib/mrp-queries';

export type RefusedLine = {
  soItemId: string;
  soDocNo: string | null;
  itemCode: string | null;
  requested: number | null;
  remaining: number | null;
};

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The Sales Order lines a refused Proceed PO pointed at, named from the refusal
 *  itself and, where it carries only ids, from the plan on screen. */
export function refusedLinesOf(payload: Record<string, unknown>, skus: readonly MrpSku[]): RefusedLine[] {
  const onPlan = new Map<string, { soDocNo: string; itemCode: string }>();
  for (const s of skus) for (const l of s.lines) onPlan.set(l.soItemId, { soDocNo: l.soDocNo, itemCode: s.itemCode });
  const raw: Array<Record<string, unknown>> = Array.isArray(payload.lines)
    ? payload.lines.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null)
    : Array.isArray(payload.soItemIds)
      ? payload.soItemIds.map((id) => ({ soItemId: id }))
      : [{ soItemId: payload.soItemId, requested: payload.requested, remaining: payload.remaining }];
  const out: RefusedLine[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const soItemId = text(r.soItemId);
    if (!soItemId || seen.has(soItemId)) continue;
    seen.add(soItemId);
    const plan = onPlan.get(soItemId);
    out.push({
      soItemId,
      soDocNo: text(r.soDocNo) ?? plan?.soDocNo ?? null,
      itemCode: text(r.itemCode) ?? plan?.itemCode ?? null,
      requested: count(r.requested),
      remaining: count(r.remaining),
    });
  }
  return out;
}

const lineLabel = (l: RefusedLine): string => {
  const name = [l.soDocNo, l.itemCode].filter(Boolean).join(' / ') || 'A line that is no longer on this plan';
  return l.requested !== null && l.remaining !== null
    ? `${name} (asked for ${l.requested}, ${Math.max(0, l.remaining)} left to order)`
    : name;
};

/** The pop-up text for a Proceed PO refused because lines are already ordered. */
export function alreadyOrderedBody(errCode: string, lines: readonly RefusedLine[]): string {
  const list = lines.map((l) => `- ${lineLabel(l)}`).join('\n');
  if (errCode === 'qty_exceeds_remaining') {
    return lines.length === 0
      ? 'Some of these lines are already fully on a purchase order, so no PO was created. Untick them and proceed again.'
      : `No PO was created. ${lines.length === 1 ? 'This line is' : 'These lines are'} already fully on a purchase order:\n${list}\n\nUntick ${lines.length === 1 ? 'it' : 'them'}, then proceed again.`;
  }
  return lines.length === 0
    ? 'Some of these lines were put on a PO after this plan was calculated. The plan has been recalculated. Review what still needs ordering and proceed again.'
    : `No PO was created. A PO was raised on ${lines.length === 1 ? 'this line' : 'these lines'} after this plan was calculated:\n${list}\n\nThe plan has been recalculated. Review what still needs ordering and proceed again.`;
}
