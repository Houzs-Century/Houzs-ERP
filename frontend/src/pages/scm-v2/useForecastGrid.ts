import { useEffect, useMemo, useState } from 'react';
import type { ForecastResponse } from '../../vendor/scm/lib/forecast-queries';
import { ownOf } from '../../vendor/shared/forecast-pnl';
import { draftOf, hasFigures, sameDraft, type ForecastDraft } from './forecastDraft';

/** Everything typed on the Forecast P&L's Actual until Save, and which of its lines stand open, kept while the other view is
 *  looked at. The server's read is taken in only while nothing typed stands in its way; leaving the page then asks. */
export function useForecastGrid(read: ForecastResponse | undefined) {
  const [draft, setDraft] = useState<ForecastDraft | null>(null);
  const [saved, setSaved] = useState<ForecastDraft | null>(null);
  const [hideEmpty, setHideEmpty] = useState(true);
  const [openLines, setOpenLines] = useState<Readonly<Record<string, boolean>>>({});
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
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const openSuppliers = (code: string, open: boolean) => setOpenLines((all) => ({ ...all, [code]: open }));
  return {
    draft, saved, setSaved, dirty,
    change: (to: (d: ForecastDraft) => ForecastDraft) => setDraft((d) => d && to(d)),
    hideEmpty, setHideEmpty, openLines, openSuppliers, added,
    addSupplier: (code: string, id: string) => {
      setAdded((all) => ({ ...all, [code]: [...(ownOf(all, code) ?? []).filter((x) => x !== id), id] }));
      openSuppliers(code, true);
    },
  };
}
export type ForecastGridState = ReturnType<typeof useForecastGrid>;
