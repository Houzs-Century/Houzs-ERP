import { useMemo, useState } from 'react';
import type { ForecastResponse } from '../../vendor/scm/lib/forecast-queries';
import { itemKey, placeBehind, useMoveOnPnlLayout, useReportLayout, withMove, type Layout, type LayoutMove } from '../../vendor/scm/lib/report-layout';

type Moved = { label: string; back: LayoutMove };
const time = (at: string | null | undefined): number => (at ? Date.parse(at) : 0);

/** The P&L's layout the Forecast P&L is laid on, and its rows dragged there (owner 2026-12-28: 「我希望在这边就可以自己拖了，
 *  这样我就不需要去layout托了」): a move shows at once and is saved by itself, is back where it was when the save is refused, and
 *  is taken back by Undo, the last one first. The layout is the one read with the forecast, or a later one this browser has saved. */
export function useForecastLayout(read: ForecastResponse['layout'] | undefined) {
  const kept = useReportLayout('pnl', false).data;
  const { mutateAsync } = useMoveOnPnlLayout();
  const [unsaved, setUnsaved] = useState<readonly LayoutMove[]>([]);
  const [moved, setMoved] = useState<readonly Moved[]>([]);
  const saved = useMemo<Layout>(
    () => (kept && time(kept.updatedAt) > time(read?.asOf) ? kept.layout : { version: 1, blocks: read?.blocks ?? {} }), [read, kept],
  );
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
export type ForecastLayout = ReturnType<typeof useForecastLayout>;
