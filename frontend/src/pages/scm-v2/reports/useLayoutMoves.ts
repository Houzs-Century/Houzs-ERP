import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../auth/AuthContext';
import { getActiveCompanyId } from '../../../lib/activeCompany';
import { useIsMobile } from '../../../mobile/useIsMobile';
import type { ForecastResponse } from '../../../vendor/scm/lib/forecast-queries';
import {
  itemKey, placeBehind, useMoveOnLayout, useReportLayout, withMove, type Layout, type LayoutMove, type ReportKey,
} from '../../../vendor/scm/lib/report-layout';
import { GRID_PHONE_WIDTH } from './FinanceGrid';
import type { Later, LayoutFor } from './laidAgain';
import type { Chart } from './layoutDrop';
import type { StatementLine } from './statementColumns';
import { inLayoutOrder } from './tableRows';

type Moved = { label: string; back: LayoutMove };
const time = (at: string | null | undefined): number => (at ? Date.parse(at) : 0);
const EMPTY: Layout = { version: 1, blocks: {} };

/** A report's layout with the rows dragged on this page in it (owner 2026-12-28: 「我希望在这边就可以自己拖了，这样我就不需要去layout
 *  托了」): a move shows at once and is saved by itself, is back where it was when the save is refused, and is taken back by Undo,
 *  the last one first. `saved`: the layout as this browser last read or saved it. */
export function useLayoutMoves(report: ReportKey, saved: Layout) {
  const { mutateAsync } = useMoveOnLayout(report);
  const [unsaved, setUnsaved] = useState<readonly LayoutMove[]>([]);
  const [moved, setMoved] = useState<readonly Moved[]>([]);
  const layout = useMemo(() => unsaved.reduce((l, m) => withMove(l, m) ?? l, saved), [saved, unsaved]);

  const save = async (move: LayoutMove): Promise<boolean> => {
    setUnsaved((all) => [...all, move]);
    const ok = await mutateAsync(move).then(() => true, () => false);
    setUnsaved((all) => all.filter((m) => m !== move));
    return ok;
  };
  return {
    layout,
    saving: unsaved.length > 0,
    last: moved.at(-1)?.label ?? null,
    move: async (move: LayoutMove, label: string) => {
      const back: LayoutMove = { ...move, to: placeBehind(layout, move.block, itemKey(move.item)) ?? 'unassigned' };
      if (await save(move)) setMoved((all) => [...all, { label, back }]);
    },
    undo: async () => {
      const last = moved.at(-1);
      if (!last) return;
      setMoved((all) => all.filter((m) => m !== last));
      if (!(await save(last.back))) setMoved((all) => [...all, last]);
    },
    settle: () => setMoved([]),
  };
}
export type LayoutMoves = ReturnType<typeof useLayoutMoves>;

/** The Forecast P&L's: the layout read with the forecast, or a later one this browser has saved. */
export function useForecastLayout(read: ForecastResponse['layout'] | undefined): LayoutMoves {
  const kept = useReportLayout('pnl', false).data;
  const saved = useMemo<Layout>(
    () => (kept && time(kept.updatedAt) > time(read?.asOf) ? kept.layout : { version: 1, blocks: read?.blocks ?? {} }), [read, kept],
  );
  return useLayoutMoves('pnl', saved);
}

/** What a table needs for its lines and groups to be dragged by their names; a table is given null where they are not.
 *  `chart`: null where an account is one row (the Forecast P&L). `shownBy`: the other pages the same layout lays, null for none. */
export type TableDrag = { report: ReportKey; moves: LayoutMoves; chart: Chart | null; hint: string; shownBy: string | null };
type DragOn = { parties: boolean; paused: boolean } & Pick<TableDrag, 'hint' | 'shownBy'>;

/** The words under a table whose rows can be dragged. */
export const dragHint = (what: string, savedFor: string, more: string): string => `Drag ${what}: it saves at once, for ${savedFor}. ${more}`;
/** The P&L's, the Balance Sheet's and a department's: a row stays in its block. */
export const IN_ITS_BLOCK = 'a line or a group by its name to move it within its block';
const NOT_SAVED_YET = 'No layout is saved yet: from the first move on, an account opened later prints under Unassigned until it is placed.';

/** A report's rows dragged on its own page (owner 2026-12-28: 「我希望houzs的报表特别是cash flow， pnl都要能拖」), by whoever may
 *  arrange it, not on a phone. `laidAt`: when the layout of each read on the page was saved (its `asOf`); `later` gives the one
 *  such a read is to be laid on again, null where it stands as it came, so a move reads no figure again. While a read is on a
 *  layout later than the one known here, somebody else's, nothing is dragged and the layout is read again. `ordered` puts a
 *  statement's lines, its columns merged, in the layout's order. `parties`: the table names every debtor and creditor. `paused`:
 *  Layout is open. */
export function useReportDrag(report: ReportKey, laidAt: ReadonlyArray<string | undefined>, { parties, paused, hint, shownBy }: DragOn) {
  const phone = useIsMobile(GRID_PHONE_WIDTH);
  const companyId = getActiveCompanyId();
  const may = useAuth().can('scm.payment_voucher.post') && !phone && companyId !== null;
  const { data: kept, refetch } = useReportLayout(report, may);
  const moves = useLayoutMoves(report, kept?.layout ?? EMPTY);
  const { layout, saving } = moves;
  const names = useMemo(() => new Map((kept?.accounts ?? []).map((a) => [a.code, a.name])), [kept]);

  const savedAt = kept?.updatedAt ?? null;
  const newest = Math.max(0, ...laidAt.map(time));
  const behind = savedAt !== null && newest > time(savedAt);
  useEffect(() => { if (may && behind) void refetch(); }, [may, behind, newest, refetch]);

  const now = useMemo<LayoutFor | null>(() => (kept && companyId !== null ? { layout, companyId } : null), [kept, layout, companyId]);
  const later = useCallback<Later>((asOf) => (saving || time(savedAt) > time(asOf) ? now : null), [saving, savedAt, now]);
  const ordered = useCallback((lines: StatementLine[]) => (now && !behind ? inLayoutOrder(report, lines, now.layout) : lines), [report, now, behind]);
  const table: TableDrag | null = may && kept && !behind && !paused
    ? { report, moves, chart: { names, parties }, hint: savedAt === null ? `${hint} ${NOT_SAVED_YET}` : hint, shownBy } : null;
  return { moves, later, ordered, table };
}
