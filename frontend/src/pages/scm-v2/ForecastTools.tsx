import { useCallback, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DateRangeButton } from '../../components/DateRangeButton';
import type { RangePresetKey } from '../../lib/dateRangePresets';
import { useReturnState } from '../../lib/returnState';
import { todayMyt } from '../../vendor/scm/lib/dates';
import type { GridFold } from './reports/FinanceGrid';
import { ReportSwitch, ReportTool, ReportToolbar, Segmented } from './reports/reportParts';
import { CodesSwitch, LevelTool, useShowCodes } from './reports/statementTools';
import { useReportTree, type Level } from './ReportLayoutTree';
import { MODES, type Mode } from './departmentPnlParts';
import { BESIDE, pastMonths } from './forecastCompare';
import { ALL_DEPARTMENTS, ASK_A_NUMBER } from './forecastPerformanceView';
import { monthsWithin } from './forecastTable';
import f from './reports/Forecast.module.css';

type Choice = { value: string; label: string };
const PRESETS: readonly RangePresetKey[] = ['wholeMonth', 'nextMonth', 'wholeQuarter', 'nextQuarter', 'wholeYear', 'next12Months', 'all'];

/** The Department P&L's tools on the forecast (owner 2026-12-21), the same on both its views and every department: the
 *  months shown (`from` and `to` are days, both empty for every month), added up or month by month, the % beside, the codes,
 *  how far the groups stand open. The address keeps the first three; `reveal` brings a month of a department into view, one
 *  gone by before `current` with Actual beside it. */
export type ForecastTools = {
  from: string; to: string; setRange: (from: string, to: string) => void;
  mode: Mode; setMode: (mode: Mode) => void;
  showPct: boolean; setShowPct: (on: boolean) => void;
  showCodes: boolean; setShowCodes: (on: boolean) => void;
  level: Level; setLevel: (level: Level) => void;
  fold: GridFold;
  reveal: (month: string, dept: string, current: string) => void;
};
export function useForecastTools(): ForecastTools {
  const [params, setParams] = useSearchParams();
  const [level, setLevel] = useReturnState<Level>('level', 'all');
  const { open, toggle } = useReportTree(level);
  const [showCodes, setShowCodes] = useShowCodes();
  const put = (at: Record<string, string | null>) => setParams((cur) => {
    const next = new URLSearchParams(cur);
    for (const [key, value] of Object.entries(at)) if (value === null) next.delete(key); else next.set(key, value);
    return next;
  }, { replace: true });
  const from = params.get('ffrom') ?? '';
  const to = params.get('fto') ?? '';
  return {
    from, to, setRange: (a, b) => put({ ffrom: a || null, fto: b || null }),
    mode: params.get('fm') === 'whole' ? 'single' : 'months', setMode: (mode) => put({ fm: mode === 'single' ? 'whole' : null }),
    showPct: params.get('fpct') !== '0', setShowPct: (on) => put({ fpct: on ? null : '0' }),
    showCodes, setShowCodes, level, setLevel, fold: { level, open, toggle },
    reveal: (month, dept, current) => {
      const gone = month < current;
      const inView = (gone ? pastMonths(current, from, to) : monthsWithin([month], from, to)).includes(month);
      put({ fm: null, fdept: dept === ALL_DEPARTMENTS ? null : dept, ...(gone ? { [BESIDE]: null } : {}), ...(inView ? {} : { ffrom: gone ? `${month}-01` : null, fto: null }) });
    },
  };
}

/** The department either forecast view shows, named by the address (`fdept`) so it stays from one view to the other; All
 *  departments when the address names none on offer. `asked`: the address names one, on offer or not. */
export function useForecastDepartment(choices: readonly Choice[]): { dept: string; label: string | null; asked: boolean; choose: (v: string) => void } {
  const [params, setParams] = useSearchParams();
  const asked = params.get('fdept');
  const named = choices.find((c) => c.value === asked && c.value !== ALL_DEPARTMENTS);
  const choose = (v: string) => setParams((cur) => {
    const next = new URLSearchParams(cur);
    if (v === ALL_DEPARTMENTS) next.delete('fdept'); else next.set('fdept', v);
    return next;
  }, { replace: true });
  return { dept: named?.value ?? ALL_DEPARTMENTS, label: named?.label ?? null, asked: asked !== null && asked !== ALL_DEPARTMENTS, choose };
}

/** What was left in a box that is no number, by the box's name. It stays in the box, in red, however often a group is folded
 *  or another department opened meanwhile; `keep` null takes it off, `drop` every one a month has. */
export function useUnread(say: (text: string) => void) {
  const [unread, setUnread] = useState<Readonly<Record<string, string>>>({});
  const only = (kept: (box: string) => boolean) => setUnread((cur) => Object.fromEntries(Object.entries(cur).filter(([box]) => kept(box))));
  const keep = useCallback((box: string, text: string | null) => {
    if (text === null) { only((x) => x !== box); return; }
    setUnread((cur) => ({ ...cur, [box]: text }));
    say(ASK_A_NUMBER);
  }, [say]);
  const drop = (month: string) => only((x) => !x.startsWith(`${month} `));
  return { unread, keep, drop };
}

/** The tools' bar of both forecast views, in the Department P&L's order, with what the choice of department means under it. */
export function ForecastToolbar({ tools, depth, dept, choices, onDept, hint, children }: {
  tools: ForecastTools; depth: number; dept: string; choices: readonly Choice[]; onDept: (v: string) => void; hint: string; children: ReactNode;
}) {
  return (
    <ReportToolbar>
      <DateRangeButton from={tools.from} to={tools.to} onChange={tools.setRange} presets={PRESETS} today={todayMyt()} label="Months" />
      <ReportTool label="Department"><Segmented label="Department" value={dept} onChange={onDept} options={choices} /></ReportTool>
      <LevelTool depth={depth} level={tools.level} onLevel={tools.setLevel} />
      <ReportTool label="Show"><Segmented options={MODES} value={tools.mode} onChange={tools.setMode} label="Whole range or by month" /></ReportTool>
      <ReportSwitch on={tools.showPct} onChange={tools.setShowPct}>% of sales</ReportSwitch>
      <CodesSwitch on={tools.showCodes} onChange={tools.setShowCodes} />
      {children}
      <span className={`${f.hint} ${f.hintLine}`}>{hint}</span>
    </ReportToolbar>
  );
}
