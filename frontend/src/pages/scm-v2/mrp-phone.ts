// What one MRP card says on a phone. The numbers and the allocation are the
// page's own; this only picks the words.
import type { MrpLine } from '../../vendor/scm/lib/mrp-queries';
import type { ModelGroup } from './mrp-model-pipeline';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import type { SkuTransferSuggestion, SofaTransferSuggestion } from '../../vendor/scm/lib/mrp-transfer-queries';
import { moveQtyOf, sofaAccepted, type TransferPicks } from './mrp-transfer';

export type MrpCardTone = 'short' | 'late' | 'ok' | 'move' | 'wait';
export type MrpCardState = { text: string; tone: MrpCardTone };

export const linesOfGroup = (g: ModelGroup): MrpLine[] => g.variants.flatMap((v) => v.lines);

const earliest = (values: Array<string | null>): string | null =>
  values.filter((v): v is string => Boolean(v)).sort()[0] ?? null;

export function mrpCardState(g: ModelGroup, moveFrom: string | null): MrpCardState {
  if (moveFrom) return { text: `Can be moved from ${moveFrom}`, tone: 'move' };
  if (g.shortage > 0) return { text: `Short ${g.shortage}`, tone: 'short' };
  const onOrder = linesOfGroup(g).filter((l) => l.source === 'po');
  if (onOrder.length === 0) return { text: 'In stock', tone: 'ok' };
  const late = onOrder.some((l) => l.poEta && l.deliveryDate && l.poEta.slice(0, 10) > l.deliveryDate.slice(0, 10));
  const arrives = onOrder.map((l) => l.poEta).filter((v): v is string => Boolean(v)).sort().at(-1);
  return { text: arrives ? `On order, arrives ${fmtDate(arrives)}` : 'On order, no arrival date', tone: late || !arrives ? 'late' : 'ok' };
}

export type MrpCardDates = { delivery: string | null; orders: string[]; orderBy: string | null; orderByPast: boolean };

export function mrpCardDates(g: ModelGroup, today: string): MrpCardDates {
  const lines = linesOfGroup(g);
  const orderBy = earliest(lines.filter((l) => l.source === 'shortage').map((l) => l.orderByDate));
  return {
    delivery: earliest(lines.map((l) => l.deliveryDate)),
    orders: [...new Set(lines.map((l) => l.soDocNo))],
    orderBy,
    orderByPast: orderBy !== null && orderBy.slice(0, 10) < today,
  };
}

/** The places a row's shortage is coming from when the picked moves cover all of it. */
export function moveFromOf(
  g: ModelGroup, skus: readonly SkuTransferSuggestion[], sofa: readonly SofaTransferSuggestion[],
  picks: TransferPicks, leftToOrder: (l: MrpLine) => number,
): string | null {
  const short = linesOfGroup(g).filter((l) => l.source === 'shortage' && l.shortageQty > 0);
  if (short.length === 0 || short.some((l) => leftToOrder(l) > 0)) return null;
  const places = [
    ...skus.flatMap((s) => s.sources.filter((x) => moveQtyOf(picks, s, x) > 0).map((x) => x.warehouseCode ?? x.warehouseName)),
    ...sofa.filter((s) => sofaAccepted(picks, s)).flatMap((s) => s.modules.flatMap((m) => m.moves.map((mv) => mv.fromWarehouseCode))),
  ].filter((v): v is string => Boolean(v));
  return places.length > 0 ? [...new Set(places)].join(', ') : 'another place';
}
