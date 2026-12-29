// ----------------------------------------------------------------------------
// PnlPicker — the P&L's views (owner 2026-11-25: 入口可以改成根据overall P&L,
// Department P&L 每个P&L 有三个view; 2026-12-04: one P&L — the Overall P&L moved
// under the Department P&L, its Forecast with it): across the top of each view, on a
// row of their own, the P&L's name and its views (reports-catalog PNL_VIEWS,
// PNL_CHOICES) — Actual (by sales invoice) | Performance (by sales order) | Forecast —
// then what the view open offers to choose itself (`children`: the Forecast's two).
// Only the views the reader may open are offered.
//
// The views turn on and off (the same day: 这个view 我可以select 我要看什么 view，也可以
// 同时显示两个还是三个): one on is that view's own page; the Forecast on beside Actual,
// or beside Performance (owner 2026-12-04: performance vs forecast performance), is the
// side-by-side table (PNL_SIDE_BY_SIDE). Actual and Performance are never on together:
// turning one on turns the other off. The last view on stays on. A reader who may not
// open the Forecast picks Actual or Performance, one at a time.
//
// A view is that report's own address — so a link to it, old or new, lands on
// it — carrying the range in use, so the dates follow the reader; between Actual and
// Performance the page's own settings (its department, its view) come along, and on
// the side-by-side table its By month. On a phone the track scrolls sideways, the open
// view kept in view. The report shell draws it, so no P&L page carries it.
// ----------------------------------------------------------------------------

import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Check } from 'lucide-react';
import {
  PNL_BY_MONTH, PNL_FAMILY_NAMES, PNL_SIDE_BY_SIDE, PNL_VIEWS, reportById, reportHref,
  type PnlChoice, type PnlFamily, type PnlView, type ReportRange,
} from '../reports-catalog';
import { ReportTool } from './reportParts';
import s from './ReportShell.module.css';

const VIEW_TITLE: Record<PnlView, string> = {
  actual: 'Actual: by sales invoice, the books',
  performance: 'Performance: by sales order (SO date), the expenses as booked',
  forecast: 'Forecast: the targets per account',
};
const NOT_CARRIED = new Set(['tab', 'dbasis', 'from', 'to']);
const TOGETHER: readonly PnlView[] = PNL_SIDE_BY_SIDE.views;
const BESIDE: PnlView = 'forecast';
const BESIDE_SAYS = 'Turn it on with Actual or Performance to see them side by side.';

const nextViews = (selected: readonly PnlView[], id: PnlView): PnlView[] => {
  if (selected.includes(id)) return selected.filter((x) => x !== id);
  return TOGETHER.filter((x) => x === id || (selected.includes(x) && (id === BESIDE || x === BESIDE)));
};

export function PnlPicker({ family, current, selected, choices, range, children }: {
  family: PnlFamily;
  current: PnlChoice | null;
  selected: readonly PnlView[];
  choices: readonly PnlChoice[];
  range: ReportRange | null;
  children: ReactNode;
}) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const nav = useRef<HTMLElement>(null);
  const name = PNL_FAMILY_NAMES[family];

  const hrefOf = (c: PnlChoice): string => {
    const item = reportById(c.report);
    const plain = reportHref(item, range);
    if (c.dbasis == null || !item.tab) return plain;
    const [path, search = ''] = plain.split('?');
    const q = new URLSearchParams({ tab: item.tab, dbasis: c.dbasis });
    if (current?.report === c.report) for (const [k, v] of params) if (!NOT_CARRIED.has(k)) q.set(k, v);
    for (const [k, v] of new URLSearchParams(search)) if (k !== 'tab') q.set(k, v);
    return `${path}?${q.toString()}`;
  };
  const openOf = (next: readonly PnlView[]): string | null => {
    if (next.length === 0) return null;
    if (next.length === 1) {
      const c = choices.find((x) => x.view === next[0]);
      return c ? hrefOf(c) : null;
    }
    const item = reportById(PNL_SIDE_BY_SIDE.report);
    const [path, search = ''] = reportHref(item, range).split('?');
    const q = new URLSearchParams({ tab: item.tab ?? PNL_SIDE_BY_SIDE.report, views: next.join(',') });
    for (const [k, v] of new URLSearchParams(search)) if (k !== 'tab') q.set(k, v);
    const by = current == null ? params.get(PNL_BY_MONTH.param) : null;
    if (by === PNL_BY_MONTH.value) q.set(PNL_BY_MONTH.param, by);
    return `${path}?${q.toString()}`;
  };
  const views = PNL_VIEWS.flatMap((v): Array<{ id: PnlView; label: string; choice: PnlChoice }> => {
    const choice = choices.find((c) => c.view === v.id);
    return choice ? [{ ...v, choice }] : [];
  });
  const toggles = TOGETHER.every((v) => views.some((x) => x.id === v));

  const openKey = `${current?.report ?? ''}|${current?.view ?? ''}|${selected.join(',')}`;
  useLayoutEffect(() => {
    for (const box of nav.current?.querySelectorAll<HTMLElement>('[data-track]') ?? []) {
      const lit = box.querySelector('[aria-current="page"], [aria-pressed="true"]');
      if (!lit) continue;
      const b = box.getBoundingClientRect();
      const l = lit.getBoundingClientRect();
      if (l.left < b.left) box.scrollLeft -= b.left - l.left;
      else if (l.right > b.right) box.scrollLeft += l.right - b.right;
    }
  }, [openKey]);

  return (
    <nav ref={nav} className={s.views} aria-label="P&L views">
      <ReportTool label={name}>
        <div className={s.segs} role="group" aria-label="View" data-track>
          {views.map((v) => {
            if (toggles && TOGETHER.includes(v.id)) {
              const on = selected.includes(v.id);
              const to = openOf(nextViews(selected, v.id));
              const says = v.id === BESIDE ? `${VIEW_TITLE[v.id]}. ${BESIDE_SAYS}` : VIEW_TITLE[v.id];
              return (
                <button key={v.id} type="button" className={`${s.seg} ${s.segToggle} ${on ? s.segOn : ''}`} aria-pressed={on}
                  title={to ? says : `${VIEW_TITLE[v.id]} — the one view shown, it stays on`}
                  onClick={() => { if (to) navigate(to); }}>
                  {on && <Check size={12} strokeWidth={2.25} aria-hidden />}
                  {v.label}
                </button>
              );
            }
            const on = v.id === current?.view;
            return (
              <Link key={v.id} to={hrefOf(v.choice)} className={`${s.seg} ${on ? s.segOn : ''}`} title={VIEW_TITLE[v.id]}
                aria-current={on ? 'page' : undefined}>
                {v.label}
              </Link>
            );
          })}
        </div>
      </ReportTool>
      {children}
    </nav>
  );
}
