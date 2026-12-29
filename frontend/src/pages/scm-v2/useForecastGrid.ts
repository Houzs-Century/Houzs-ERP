import { useEffect, useMemo, useState } from 'react';
import { useReturnState } from '../../lib/returnState';
import type { ForecastResponse } from '../../vendor/scm/lib/forecast-queries';
import { ownOf } from '../../vendor/shared/forecast-pnl';
import { draftOf, hasFigures, sameDraft, type ForecastDraft } from './forecastDraft';

/** Everything typed on the Forecast P&L's Actual until Save, and which of its lines stand open, kept while the other view is
 *  looked at. The server's read is taken in only while nothing typed stands in its way; the page asks before it is left
 *  (ForecastPnl.tsx). */
export function useForecastGrid(read: ForecastResponse | undefined) {
  const [draft, setDraft] = useState<ForecastDraft | null>(null);
  const [saved, setSaved] = useState<ForecastDraft | null>(null);
  const [hideEmpty, setHideEmpty] = useState(true);
  const [openLines, setOpenLines] = useState<Readonly<Record<string, boolean>>>({});
  const [openRooms, setOpenRooms] = useReturnState<Readonly<Record<string, boolean>>>('forecast-showrooms-open', {});
  const [added, setAdded] = useState<Readonly<Record<string, readonly string[]>>>({});

  const dirty = useMemo(() => draft !== null && saved !== null && !sameDraft(draft, saved), [draft, saved]);
  useEffect(() => {
    if (!read || dirty) return;
    const next = draftOf(read);
    setDraft(next);
    setSaved(next);
    setHideEmpty(hasFigures(next) || read.auto?.ok === true);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the server's grid is adopted only when nothing typed stands in the way; `dirty` is the guard, not a trigger
  }, [read]);

  const openSuppliers = (code: string, open: boolean) => setOpenLines((all) => ({ ...all, [code]: open }));
  return {
    draft, saved, setSaved, dirty,
    change: (to: (d: ForecastDraft) => ForecastDraft) => setDraft((d) => d && to(d)),
    hideEmpty, setHideEmpty, openLines, openSuppliers, added,
    openRooms, openShowrooms: (code: string, open: boolean) => setOpenRooms((all) => ({ ...all, [code]: open })),
    addSupplier: (code: string, id: string) => {
      setAdded((all) => ({ ...all, [code]: [...(ownOf(all, code) ?? []).filter((x) => x !== id), id] }));
      openSuppliers(code, true);
    },
  };
}
export type ForecastGridState = ReturnType<typeof useForecastGrid>;
