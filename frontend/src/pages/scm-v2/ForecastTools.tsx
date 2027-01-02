import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DateRangeButton } from '../../components/DateRangeButton';
import type { RangePresetKey } from '../../lib/dateRangePresets';
import { useReturnState } from '../../lib/returnState';
import { useToday } from '../../hooks/useToday';
import type { GridFold } from './reports/FinanceGrid';
import { ReportSwitch, ReportToolbar, Segmented, TickBoxes } from './reports/reportParts';
import { CodesSwitch, LevelTool, useShowCodes } from './reports/statementTools';
import { AboutFigures, DisplayTools } from './reports/ToolbarPop';
import { useReportTree, type Level } from './ReportLayoutTree';
import type { ShowroomUnit } from '../../vendor/scm/lib/department-queries';
import { tickedOf, tickedParam, withNames } from './departmentPnlPage';
import { MODES, type Mode } from './departmentPnlParts';
import { BESIDE, pastMonths } from './forecastCompare';
import { ALL_DEPARTMENTS, ASK_A_NUMBER } from './forecastPerformanceView';
import type { ShowroomParts } from './forecastShowrooms';
import { monthsWithin } from './forecastTable';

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

/** The department a forecast view shows. `dept`: whose figures, one showroom's own key where it is ticked alone; `choice`: the
 *  button pressed; `label`: its name, `names` the same with the showrooms in it; `asked`: the address names one, on offer or
 *  not; `showrooms`: on the Showroom, its parts and those ticked. */
export type ForecastDepartment = {
  dept: string; choice: string; label: string | null; names: string | null; asked: boolean; choose: (v: string) => void;
  showrooms: { units: readonly ShowroomUnit[]; ticked: readonly ShowroomUnit[]; tick: (keys: string[]) => void } | null;
};
/** The department either forecast view shows, named by the address (`fdept`) so it stays from one view to the other; All
 *  departments when the address names none on offer. A company told apart by showroom (`parts`) has them under the one
 *  Showroom, those ticked in `fsr` (every one at first, Others off); an address naming one of them shows it alone. */
export function useForecastDepartment(choices: readonly Choice[], parts: ShowroomParts | null): ForecastDepartment {
  const [params, setParams] = useSearchParams();
  const asked = params.get('fdept');
  const ticks = params.get('fsr');
  const units = parts?.units ?? null;
  const put = (at: Record<string, string | null>) => setParams((cur) => {
    const next = new URLSearchParams(cur);
    for (const [key, value] of Object.entries(at)) if (value === null) next.delete(key); else next.set(key, value);
    return next;
  }, { replace: true });
  const ticked = useMemo(() => {
    const one = units?.find((u) => u.key === asked);
    return one ? [one] : units ? tickedOf(ticks, units) : [];
  }, [units, asked, ticks]);
  const onShowroom = parts !== null && (asked === parts.key || parts.units.some((u) => u.key === asked));
  const named = choices.find((c) => c.value === (onShowroom ? parts.key : asked) && c.value !== ALL_DEPARTMENTS);
  const at = { choice: named?.value ?? ALL_DEPARTMENTS, asked: asked !== null && asked !== ALL_DEPARTMENTS, choose: (v: string) => put({ fdept: v === ALL_DEPARTMENTS ? null : v }) };
  if (!named || !onShowroom) return { ...at, dept: at.choice, label: named?.label ?? null, names: named?.label ?? null, showrooms: null };
  const alone = ticked.length === 1 ? ticked[0]! : null;
  return {
    ...at, dept: alone?.key ?? parts.key, label: alone?.label ?? named.label, names: alone?.label ?? withNames(named.label, ticked),
    showrooms: { units: parts.units, ticked, tick: (keys) => put({ fdept: parts.key, fsr: tickedParam(keys, parts.units) }) },
  };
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

/** The tools' bar of both forecast views, in the Department P&L's order: how the figures are shown is under Display, with the
 *  view's own (`display`), what there is to know about them behind the "i" (`about`); `children`: what else the view does. */
export function ForecastToolbar({ tools, depth, department, display, about, children }: {
  tools: ForecastTools; depth: number; department: Pick<ForecastDepartment, 'choice' | 'choose' | 'showrooms'> & { choices: readonly Choice[] };
  display: ReactNode; about: readonly string[]; children: ReactNode;
}) {
  const today = useToday();
  const { choice, choices, choose, showrooms } = department;
  return (
    <ReportToolbar>
      <DateRangeButton from={tools.from} to={tools.to} onChange={tools.setRange} presets={PRESETS} today={today} label="Months" />
      <Segmented label="Department" value={choice} onChange={choose} options={choices} />
      {showrooms && <TickBoxes options={showrooms.units} ticked={showrooms.ticked.map((u) => u.key)} onChange={showrooms.tick} label="Showrooms" />}
      <Segmented options={MODES} value={tools.mode} onChange={tools.setMode} label="Whole range or by month" />
      <DisplayTools>
        <LevelTool depth={depth} level={tools.level} onLevel={tools.setLevel} />
        <ReportSwitch on={tools.showPct} onChange={tools.setShowPct}>% of sales</ReportSwitch>
        <CodesSwitch on={tools.showCodes} onChange={tools.setShowCodes} />
        {display}
      </DisplayTools>
      {children}
      <AboutFigures says={about} />
    </ReportToolbar>
  );
}
