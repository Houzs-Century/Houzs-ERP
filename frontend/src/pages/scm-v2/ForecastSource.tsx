import { useReturnState } from '../../lib/returnState';
import type { DeptLinesAsk, ShowroomUnit } from '../../vendor/scm/lib/department-queries';
import { NO_DEPARTMENT, type ForecastBlockKey, type ForecastDepartments, type ForecastPlaces, type ForecastTeam } from '../../vendor/shared/forecast-pnl';
import { DeptLinesPanel, DrillPanel, type DrillRow } from './DepartmentPnlLines';
import { RatePanel } from './DepartmentPnlUnits';
import { datesOf, spanText } from './departmentPnlParts';
import { windowName } from './forecastActualView';
import { ALL_DEPARTMENTS, betweenSen } from './forecastPerformanceView';
import type { ShowroomParts } from './forecastShowrooms';
import { teamParts, type ForecastTablePart, type MonthViews, type Scopes } from './forecastTable';
import f from './reports/Forecast.module.css';

const TEAM_KEY = 'team:';
const ORDER_KEY = 'order:';
const HQ = 'ga';

/** One line of what a figure comes from: whose it is, what it is, how it was got. */
export const sourceRow = ({ day = null, row = null, account = null, text = null, how = null, ...x }: Pick<DrillRow, 'id' | 'month' | 'sen'> & Partial<Pick<DrillRow, 'day' | 'row' | 'account' | 'text' | 'how'>>): DrillRow =>
  ({ ...x, day, row, region: null, doc: null, document: null, ref: null, account, text, how });

/** The Department P&L's lines behind an average: the booked ones of the account, or of an HQ team's pay (`team:…`), over the
 *  months averaged, as the block it stands in (`block`) prints them. `groups`: on orders, the sales and the cost account of each
 *  product group of them, whose lines are the orders' own (null for a company whose fairs stand in for them, and on Actual);
 *  none where the layout has such an account in another block than its own (`home`), as the orders are read by the block.
 *  `parts`: a company told apart by showroom has their lines, and those that name none, under its one Showroom department;
 *  `ticked`: those the figure is of, where it is of that department. */
export function linesBehind(at: {
  basis: DeptLinesAsk['basis']; dept: string; block: ForecastBlockKey; home: ForecastBlockKey; key: string; months: readonly string[];
  groups: ForecastPlaces['groups'] | null; parts: ShowroomParts | null; ticked: readonly ShowroomUnit[];
}): DeptLinesAsk | null {
  const { basis, dept, block, home, key, months, groups, parts, ticked } = at;
  const side = home === 'tradingIncome' ? 'sales' : home === 'costOfSales' ? 'cost' : null;
  const orders = side === null ? [] : Object.entries(groups ?? {}).filter(([, on]) => on[side] === key).map(([group]) => `${ORDER_KEY}${group}`);
  if (months.length === 0 || (orders.length > 0 && block !== home)) return null;
  const view = dept === ALL_DEPARTMENTS || dept === NO_DEPARTMENT ? 'all' : key.startsWith(TEAM_KEY) ? 'ga' : 'dept';
  const whose = parts?.units.some((u) => u.key === dept) ? [dept] : parts?.key === dept ? ticked.map((u) => u.key) : null;
  return { view, basis, d: (whose && parts ? parts.key : dept) as DeptLinesAsk['d'], block, ...datesOf(months), keys: [key, ...orders], showrooms: whose };
}

/** What a figure of the forecast opens (owner 2026-12-21, as Actual's open their ledger lines): what it comes from, part by
 *  part, the total the figure itself; and, for one that comes from the last 3 months, their booked lines or their orders on a
 *  press (`ask`). */
export function SourcePanel({ title, sub, rows, ask, onClose }: { title: string; sub: string; rows: () => DrillRow[]; ask: DeptLinesAsk | null; onClose: () => void }) {
  const [booked, setBooked] = useReturnState('forecast-booked', false);
  const over = ask ? windowName([ask.from.slice(0, 7), ask.to.slice(0, 7)]) : '';
  const lines = ask?.keys.some((k) => k.startsWith(ORDER_KEY)) ? { press: `Show the orders of ${over}`, sub: `orders of ${over}` } : { press: `Show the lines booked over ${over}`, sub: `booked over ${over}` };
  return (
    <>
      <DrillPanel title={title} sub={sub} rows={rows()} ledger={null} onClose={onClose} />
      {ask && !booked && <button type="button" className={`${f.btn} ${f.booked}`} onClick={() => setBooked(true)}>{lines.press}</button>}
      {ask && booked && <div className={f.bookedLines}><DeptLinesPanel title={title} sub={`${lines.sub}, the months averaged`} ask={ask} onClose={() => setBooked(false)} /></div>}
    </>
  );
}

/** What the table's groups, charges and HQ teams open, the same in both views, and `sub`, the months and the department a
 *  column's figure is of. `averaged`: what a 3-month average says; `averagedOver`: its months; `teams`: G&A's, with a payroll
 *  account's average there. */
export function tableSources(at: {
  basis: DeptLinesAsk['basis']; dept: string; label: string | null; scopes: Scopes; views: MonthViews;
  between: ForecastDepartments['between']; averaged: string; averagedOver: readonly string[]; teams: readonly ForecastTeam[]; lines: Partial<ForecastDepartments['lines']>;
}): Pick<ForecastTablePart, 'groupDetail' | 'chargeDetail' | 'teams' | 'averaged'> & { sub: (key: string) => string } {
  const { basis, dept, scopes, views, averaged, averagedOver } = at;
  const monthsOf = (key: string): readonly string[] => scopes.get(key) ?? [];
  const sub = (key: string): string => `${spanText(monthsOf(key))}${at.label ? ` · ${at.label}` : ''} · forecast`;
  const list = dept === HQ ? at.teams : [];
  const usual = (code: string): number => at.lines[code]?.[HQ] ?? 0;
  return {
    sub,
    averaged,
    groupDetail: (block, title, codes) => (key, close) => {
      const parts = (m: string) => {
        const v = views[m];
        if (!v) return [];
        const fairs = codes ? [] : v.fairs.map((x) => ({ ...x, id: x.key, name: x.label }));
        const figures = v.figures.filter((x) => !codes || codes.includes(x.id)).map((x) => ({ ...x, name: x.label }));
        const accounts = v.lines.filter((l) => !codes || codes.includes(l.code)).map((l) => ({ ...l, id: l.code, name: `${l.code} · ${l.name}` }));
        return [...fairs, ...figures, ...accounts].filter((x) => x.block === block && x.amountSen !== 0).map((x) => ({ id: x.id, name: x.name, sen: x.amountSen }));
      };
      if (!monthsOf(key).some((m) => parts(m).length > 0)) return null;
      return (
        <SourcePanel title={title} sub={sub(key)} ask={null} onClose={close}
          rows={() => monthsOf(key).flatMap((m) => parts(m).map((x) => sourceRow({ id: `${m}:${x.id}`, month: m, sen: x.sen, account: x.name })))} />
      );
    },
    chargeDetail: (id, title) => (key, close) => {
      const months = monthsOf(key).filter((m) => betweenSen(views[m], id) !== 0);
      if (months.length === 0) return null;
      const bp = at.between.find((b) => b.id === id)?.bp ?? null;
      const sen = (m: string): number => betweenSen(views[m], id);
      if (bp === null) {
        return <SourcePanel title={title} sub={sub(key)} ask={null} onClose={close} rows={() => months.map((m) => sourceRow({ id: m, month: m, sen: sen(m), how: averaged }))} />;
      }
      return (
        <RatePanel title={title} sub={sub(key)} bp={bp} months={months} base={Object.fromEntries(months.map((m) => [m, views[m]?.baseSen ?? 0]))}
          cells={Object.fromEntries(months.map((m) => [m, sen(m)]))} onClose={close} />
      );
    },
    teams: {
      list, usual,
      parts: (m) => teamParts(list, usual, views[m]),
      detail: (team, title) => (key, close) => {
        const parts = monthsOf(key).map((m) => ({ m, sen: teamParts(list, usual, views[m])[team] ?? 0 })).filter((x) => x.sen !== 0);
        if (parts.length === 0) return null;
        const paidOn = new Set(list.filter((t) => t.key === team).map((t) => t.code));
        const { block, home } = parts.flatMap(({ m }) => views[m]!.lines).find((l) => paidOn.has(l.code))!;
        return (
          <SourcePanel title={title} sub={sub(key)} ask={linesBehind({ basis, dept, block, home, key: team, months: averagedOver, groups: null, parts: null, ticked: [] })} onClose={close}
            rows={() => parts.map((x) => sourceRow({ id: x.m, month: x.m, sen: x.sen, how: `Its part of the pay above, as the teams' pay was booked over ${windowName(averagedOver)}.` }))} />
        );
      },
    },
  };
}
