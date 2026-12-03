import type { MrpLine, MrpSku } from '../../vendor/scm/lib/mrp-queries';

const norm = (s: string): string => s.replace(/\s+/g, '').toUpperCase();

/** Lines on the 3 Dec 2026 staff guide "Orders showing Needs PO although the PO
 *  was already received" (owner 2026-12-03): held off the ordering list until the
 *  warehouse has checked them. Remove a line here once it is resolved. */
const STOCK_CHECK_LINES: ReadonlyArray<readonly [soDocNo: string, itemCode: string]> = [
  ['HC-SO-011850', 'CELENE (A)-(Q)'],
  ['HC-SO-012267', 'CELENE (A)-(SK)'],
  ['HC-SO-000870', 'CODY-(K)'],
  ['HC-SO-005060', 'CODY-(K)'],
  ['HC-SO-002995', 'CODY-(Q)'],
  ['HC-SO-003925', 'CODY-(Q)'],
  ['HC-SO-007004', 'CODY-(Q)'],
  ['HC-SO-012951', 'CODY-(Q)'],
  ['HC-SO-006772', 'DIVAN ONLY-(Q)'],
  ['HC-SO-008042', 'FENRIR-(Q)'],
  ['HC-SO-006904', 'HILTON (A)-(Q)'],
  ['HC-SO-2610-269', 'HILTON (A)-(Q)'],
  ['HC-SO-008586', 'JAGER-(Q)'],
  ['HC-SO-011371', 'SQUARE PILLOW'],
  ['HC-SO-011561', 'SQUARE PILLOW'],
  ['HC-SO-010797', 'TRION (A) (HB STR)-(K)'],
  ['HC-SO-011745', 'TRION (A) (HB STR)-(K)'],
  ['HC-SO-011850', 'TRION (A) (HB STR)-(K)'],
  ['HC-SO-000816', 'CASUAL-(K)'],
  ['HC-SO-011581', 'CELENE (A)-(K)'],
  ['HC-SO-013179', 'CODY ADJUSTABLE BED (S+S)-(K)'],
  ['HC-SO-000013', 'DIVAN ONLY-(K)'],
  ['HC-SO-009468', 'REGAL (A)-(Q)'],
  ['HC-SO-012239', 'TIFANNY-(Q)'],
  ['HC-SO-000524', 'TRION (A)-(K)'],
  ['HC-SO-000822', 'TRION (A)-(K)'],
  ['HC-SO-011571', '8050-2S'],
  ['HC-SO-011733', '9058-1A(RHF)'],
  ['HC-SO-011733', '9058-1NA'],
  ['HC-SO-011733', '9058-2A(LHF)'],
  ['HC-SO-011733', '9058-CNR'],
  ['HC-SO-011733', '9058-CONSOLE'],
  ['HC-SO-006002', 'CASUAL-(K)'],
  ['HC-SO-007004', 'CASUAL-(K)'],
  ['HC-SO-009719', 'CELENE 2.0 (A) (F)-(Q)'],
  ['HC-SO-010073', 'CROWN (SS+S)'],
  ['HC-SO-000524', 'SIMPLE-(Q)'],
  ['HC-SO-000814', 'SQUARE PILLOW'],
  ['HC-SO-000524', 'VALKYRIE-(Q)'],
  ['HC-SO-2610-175', 'JAGER-(Q)'],
  ['HC-SO-010070', 'SQUARE PILLOW'],
  ['HC-SO-012479', 'ELEGANT (A)-(K)'],
  ['HC-SO-011246', 'HILTON (A)-(K)'],
];

const lineKey = (soDocNo: string, itemCode: string): string => `${norm(soDocNo)}|${norm(itemCode)}`;
const STOCK_CHECK_KEYS = new Set(STOCK_CHECK_LINES.map(([so, code]) => lineKey(so, code)));

export const STOCK_CHECK_LINE_COUNT = STOCK_CHECK_KEYS.size;

/** Turns the editable list's text (one SO number per line, commas allowed) into SO numbers. */
export const parseHoldSoText = (text: string): string[] =>
  [...new Set(text.split(/[\s,;]+/).map(norm).filter(Boolean))];

/** Is this line under stock check: on the built-in guide list (SO + item), or on
 *  an SO number the owner added (the whole order)? */
export function isStockCheckHold(
  sku: Pick<MrpSku, 'itemCode'>,
  line: Pick<MrpLine, 'soDocNo'>,
  extraSoDocNos: readonly string[],
): boolean {
  if (STOCK_CHECK_KEYS.has(lineKey(line.soDocNo, sku.itemCode))) return true;
  const so = norm(line.soDocNo);
  return extraSoDocNos.some((x) => norm(x) === so);
}
