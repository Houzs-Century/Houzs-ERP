import { Fragment, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useReturnState } from '../../../lib/returnState';
import { cellText, fmtPctBeside, type GridColumn, type GridRow, type GridValue } from './FinanceGrid';

const boxesOf = (v: GridValue) => (v != null && typeof v === 'object' && 'sen' in v ? v.boxes : null);
type Cell = { c: GridColumn; node: ReactNode };
const byMonth = (cells: readonly Cell[]): Cell[][] => {
  const out: Cell[][] = [];
  for (const x of cells) { const last = out.at(-1); if (last && last[0]!.c.over === x.c.over) last.push(x); else out.push([x]); }
  return out;
};

/** The same rows on a phone: the name, its total, and every other column one press down, under the heading over them (`over`). */
export function FinanceGridPhone({ layoutKey, columns, rows, isOpen, toggle, showPct }: {
  layoutKey: string;
  columns: GridColumn[];
  rows: GridRow[];
  isOpen: (r: GridRow, depth: number) => boolean;
  toggle: (id: string, openNow: boolean) => void;
  showPct: boolean;
}) {
  const [shownRows, setShownRows] = useReturnState<ReadonlySet<string>>(`phone-shown:${layoutKey}`, new Set());
  const [drill, setDrill] = useReturnState<{ key: string; col: string } | null>(`phone-drill:${layoutKey}`, null);
  const close = () => setDrill(null);
  const main = columns.find((c) => c.total && !(c.over && c.group)) ?? [...columns].reverse().find((c) => c.kind === 'money');
  const printed = (r: GridRow, c: GridColumn): ReactNode => {
    const v = r.cells[c.key];
    if (v != null && typeof v === 'object' && 'node' in v) return v.node;
    return boxesOf(v) ?? cellText(v, c.kind, r);
  };
  const out: ReactNode[] = [];
  const line = (r: GridRow, depth: number, label: string, key: string, values: boolean, title: boolean, beneathArrow: boolean) => {
    const open = shownRows.has(key);
    const cells = values ? columns.flatMap((c): Cell[] => {
      const node = printed(r, c);
      return node == null || node === '' ? [] : [{ c, node }];
    }) : [];
    const headline = cells.find((x) => x.c === main && boxesOf(r.cells[x.c.key]) == null)?.node;
    const grouped = title && r.kids != null;
    const groupOpen = grouped && isOpen(r, depth);
    out.push(
      <li key={key} className="border-b border-border-subtle" data-row={key} style={{ paddingLeft: depth * 12 }}>
        <div className={`flex min-h-[44px] items-stretch${beneathArrow ? ' pl-9' : ''}`}>
          {grouped && (
            <button type="button" className="flex w-11 shrink-0 items-center justify-center text-ink-muted" aria-expanded={groupOpen}
              aria-label={`${groupOpen ? 'Close' : 'Open'} ${r.label}`} onClick={() => toggle(r.id, groupOpen)}>
              {groupOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            </button>
          )}
          {title && r.lead && <span className="flex shrink-0 items-center [&>button]:h-11 [&>button]:w-9">{r.lead}</span>}
          <button type="button" disabled={cells.length === 0} aria-expanded={cells.length ? open : undefined}
            className="flex min-w-0 flex-1 items-center justify-between gap-3 px-2 py-1.5 text-left"
            onClick={() => setShownRows((was) => { const next = new Set(was); if (next.has(key)) next.delete(key); else next.add(key); return next; })}>
            <span className="min-w-0 break-words text-[13px] font-semibold text-ink">
              {label}
              {title && r.cap && <span className="block text-[11.5px] font-normal text-ink-muted">{r.cap}</span>}
            </span>
            <span className="shrink-0 text-right text-[13px] font-semibold tabular-nums text-ink">{headline}</span>
          </button>
        </div>
        {open && byMonth(cells).map((its) => (
          <Fragment key={its[0]!.c.key}>
            {its[0]!.c.over && <p className="px-2 pt-1 text-[12px] font-semibold text-ink">{its[0]!.c.over}</p>}
            <dl className="space-y-1 px-2 pb-2 text-[13px]">
              {its.map(({ c, node }) => {
                const boxed = boxesOf(r.cells[c.key]) != null;
                const column = c.group ? `${c.group} · ${c.label}` : c.label;
                const more = r.detail != null && r.detail(c.key, close) != null;
                const pct = showPct && !boxed ? r.pct?.[c.key] : null;
                return (
                  <div key={c.key} className="flex min-h-[32px] items-center justify-between gap-3">
                    <dt className="min-w-0 text-ink-muted">{column}</dt>
                    <dd className="min-w-0 text-right tabular-nums text-ink [&>input]:max-w-[104px]">
                      {more && !boxed
                        ? <button type="button" className="min-h-[44px] font-semibold text-primary underline" onClick={() => setDrill(drill?.key === key && drill.col === c.key ? null : { key, col: c.key })}>{node}</button>
                        : node}
                      {pct != null && <span className="ml-1.5 text-ink-muted">{fmtPctBeside(pct)}</span>}
                      {more && boxed && <button type="button" className="ml-2 min-h-[44px] text-primary underline" onClick={() => setDrill({ key, col: c.key })}>Where from</button>}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </Fragment>
        ))}
        {drill?.key === key && r.detail && <div className="overflow-x-auto pb-2">{r.detail(drill.col, close)}</div>}
      </li>,
    );
  };
  const walk = (list: GridRow[], depth: number, beneathArrow: boolean) => {
    for (const r of list) {
      const open = r.kids ? isOpen(r, depth) : false;
      line(r, depth, r.label, r.id, !open, true, beneathArrow);
      if (r.kids && open) {
        walk(r.kids, depth + 1, false);
        if (r.totalLabel !== null) line(r, depth, r.totalLabel ?? `Total ${r.label}`, `total:${r.id}`, true, false, false);
      }
      if (!r.kids && r.under) walk(r.under, depth + 1, Boolean(r.lead));
    }
  };
  walk(rows, 0, false);
  return <ul className="m-0 list-none p-0">{out}</ul>;
}
