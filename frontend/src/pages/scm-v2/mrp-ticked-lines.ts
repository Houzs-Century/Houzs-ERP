import type { MrpSku } from '../../vendor/scm/lib/mrp-queries';

export type TickedLine = {
  soItemId: string;
  soDocNo: string | null;
  itemCode: string | null;
  qty: number | null;
  shown: boolean;
  sent: boolean;
};

/** Every ticked Sales Order line, the ones the table shows first. `sentIds` are
 *  the lines Proceed PO would send now: the search box hides a row without
 *  taking it out of the order, the date window and the stock-check hold take it out. */
export function tickedLinesOf(
  selected: ReadonlySet<string>,
  skus: readonly MrpSku[],
  sentIds: ReadonlySet<string>,
  shownIds: ReadonlySet<string>,
): TickedLine[] {
  const onPlan = new Map<string, { soDocNo: string; itemCode: string; qty: number }>();
  for (const s of skus) {
    for (const l of s.lines) onPlan.set(l.soItemId, { soDocNo: l.soDocNo, itemCode: s.itemCode, qty: l.shortageQty });
  }
  const out: TickedLine[] = [];
  for (const soItemId of selected) {
    const plan = onPlan.get(soItemId);
    out.push({
      soItemId,
      soDocNo: plan?.soDocNo ?? null,
      itemCode: plan?.itemCode ?? null,
      qty: plan?.qty ?? null,
      shown: shownIds.has(soItemId),
      sent: sentIds.has(soItemId),
    });
  }
  return out.sort((a, b) =>
    Number(b.shown) - Number(a.shown)
    || Number(b.sent) - Number(a.sent)
    || (a.soDocNo ?? '').localeCompare(b.soDocNo ?? '')
    || (a.itemCode ?? '').localeCompare(b.itemCode ?? ''));
}

export function tickedSummary(lines: readonly TickedLine[]): string {
  const hidden = lines.filter((l) => !l.shown).length;
  return hidden > 0 ? `${lines.length} ticked · ${hidden} not shown` : `${lines.length} ticked`;
}
