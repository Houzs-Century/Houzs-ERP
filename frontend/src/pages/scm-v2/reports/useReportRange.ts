
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { followRange, isIsoDay, monthStart, presetRange, type RangePresetKey } from '../../../lib/dateRangePresets';
import type { ReportRange } from '../reports-catalog';
import { readSavedRange, saveRange } from './reportPrefs';
import { useOnNewDay, useToday } from '../../../hooks/useToday';

export const REPORT_DEFAULT_PRESET: RangePresetKey = 'thisMonth';

/** Where the range in use came from: the address, the tab's last pick, or the default. */
export type ReportRangeSource = 'url' | 'saved' | 'default';

const urlDay = (v: string | null): string => (v && isIsoDay(v) ? v : '');

/** The range in use: the address's, else the tab's last, else This month. */
export function resolveReportRange(params: URLSearchParams, today: string): ReportRange & { source: ReportRangeSource } {
  if (params.has('from') || params.has('to')) {
    return { from: urlDay(params.get('from')), to: urlDay(params.get('to')), source: 'url' };
  }
  const saved = readSavedRange(today);
  if (saved) return { ...saved, source: 'saved' };
  return { ...presetRange(REPORT_DEFAULT_PRESET, today), source: 'default' };
}

/** Both ends real days, From not after To — the only range a report reads. */
export const isUsableRange = (r: ReportRange): boolean =>
  isIsoDay(r.from) && isIsoDay(r.to) && r.from <= r.to;

export type ReportRangeState = ReportRange & {
  today: string;
  source: ReportRangeSource;
  usable: boolean;
  setRange: (from: string, to: string) => void;
  setAsAt: (day: string) => void;
};

/** The range a report is on, and its setters. The standard range is kept out of the
 *  address, so a tab opened again next month is on that month. */
export function useReportRange(): ReportRangeState {
  const [params, setParams] = useSearchParams();
  const today = useToday();
  const { from, to, source } = resolveReportRange(params, today);

  const setRange = useCallback((f: string, t: string) => {
    if (isUsableRange({ from: f, to: t })) saveRange({ from: f, to: t }, today);
    const standard = presetRange(REPORT_DEFAULT_PRESET, today);
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (f === standard.from && t === standard.to) { next.delete('from'); next.delete('to'); } else { next.set('from', f); next.set('to', t); }
      return next;
    }, { replace: true });
  }, [setParams, today]);

  useOnNewDay(today, (was) => {
    const moved = source === 'url' ? followRange({ from, to }, was, today) : null;
    if (moved) setRange(moved.from, moved.to);
  });

  const setAsAt = useCallback((day: string) => {
    const f = !day ? from : from && from <= day ? from : monthStart(day);
    setRange(f, day);
  }, [from, setRange]);

  return useMemo(() => ({
    from, to, today, source, usable: isUsableRange({ from, to }), setRange, setAsAt,
  }), [from, to, today, source, setRange, setAsAt]);
}
