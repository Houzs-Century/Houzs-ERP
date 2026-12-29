
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, GripVertical } from 'lucide-react';
import { fmtSenPlain } from '../../../../../shared/src/vendor/shared/format';
import { fmtPct, folderOpen, foldsChildren, nameWithoutCode, totalsBelow } from '../../../vendor/scm/lib/report-layout';
import { headCells } from '../../../vendor/scm/lib/report-sheet';
import { returnBox, useReturnState, useWhenChanged } from '../../../lib/returnState';
import { AccountLinesRow } from '../AccountLinesRow';
import { AccountCell } from '../JournalEntryCards';
import type { Level, ReportTree } from '../ReportLayoutTree';
import { DragRows, NOT_LAID } from './DragRows';
import { heldRow, laidRows } from './layoutDrop';
import { columnsSpan, headingWords, headingsOver, type StatementColumn, type StatementLine } from './statementColumns';
import { useStatementWidths, type WidthGroup } from './statementWidths';
import { dropId, statementRows } from './tableRows';
import type { TableDrag } from './useLayoutMoves';
import s from './Statement.module.css';

const ALL = '*';

const padOf = (depth: number): number => 12 + 16 * Math.max(0, depth - 1);
const FOLD_BUTTON = 22;
const nameAt = (depth: number): number => padOf(depth) + (depth > 0 ? FOLD_BUTTON : 0);

/** An account line's name without the code printed before it. */
export const nameOf = (l: Pick<StatementLine, 'label' | 'code'>): string => nameWithoutCode(l.label, l.code);

/** The columns a line's running cells cover — every column after a cell's first, by index. */
export function coveredBy(columns: StatementColumn[], spans: StatementLine['spans']): Set<number> {
  const out = new Set<number>();
  if (!spans) return out;
  columns.forEach((c, ci) => {
    for (let k = 1; k < (spans[c.key] ?? 1); k += 1) out.add(ci + k);
  });
  return out;
}

/** The accounts a category stands for: every account line under it. */
export function codesUnder(lines: StatementLine[], i: number): string[] {
  const out: string[] = [];
  const depth = lines[i]!.depth;
  for (let j = i + 1; j < lines.length && lines[j]!.depth > depth; j += 1) {
    const l = lines[j]!;
    if (l.kind === 'row' && l.code) out.push(l.code);
  }
  return out;
}

export type StatementTableProps = {
  widthsKey: string;
  head: string;
  columns: StatementColumn[];
  lines: StatementLine[];
  shown: StatementLine[];
  level: Level;
  tree: ReportTree;
  showPct: boolean;
  /** An account's code before its name — the Codes switch (owner 2026-11-27: 代码可以收起来，但要能有个按钮点开). */
  showCodes: boolean;
  fmt?: (sen: number) => string;
  finalId?: string;
  strongIds?: ReadonlySet<string>;
  onCategoryFigure?: (codes: string[], column: StatementColumn) => void;
  noteAfter?: (line: StatementLine) => ReactNode;
  note?: ReactNode;
  drillKey: string;
  ariaLabel: string;
  drillRows?: 'accounts' | 'figures';
  renderLines?: (line: StatementLine, column: StatementColumn | null, close: () => void, colSpan: number) => ReactNode;
  figureOpens?: (line: StatementLine, column: StatementColumn, across: boolean) => boolean;
  onOpenRow?: (line: StatementLine) => void;
  accountCell?: boolean;
  estimateOf?: (line: StatementLine, column: StatementColumn) => string | null;
  drag: TableDrag | null;
};

export function StatementTable({
  widthsKey, head, columns, lines, shown, level, tree, showPct, showCodes, fmt = fmtSenPlain,
  finalId, strongIds, onCategoryFigure, noteAfter, note, drillKey, ariaLabel, drillRows = 'accounts', renderLines,
  figureOpens, onOpenRow, accountCell = false, estimateOf, drag,
}: StatementTableProps) {
  const w = useStatementWidths(widthsKey);
  const [drill, setDrill] = useReturnState<Record<string, string>>(`drill:${widthsKey}`, {});
  useWhenChanged(drillKey, () => setDrill({}));
  const toggleDrill = (id: string, key: string) => setDrill((d) => {
    const next = { ...d };
    if (next[id] === key) delete next[id]; else next[id] = key;
    return next;
  });

  const wrapRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLTableCellElement>(null);
  const [room, setRoom] = useState<{ visible: number; name: number } | null>(null);
  useLayoutEffect(() => {
    const el = wrapRef.current;
    const name = nameRef.current;
    if (!el || !name) return undefined;
    const measure = () => setRoom({ visible: el.clientWidth, name: name.offsetWidth });
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(name);
    return () => ro.disconnect();
  }, []);

  const laid = useMemo(() => (drag ? laidRows(drag.report, statementRows(lines), drag.moves.layout, drag.chart) : NOT_LAID), [drag, lines]);

  const span = columnsSpan(columns);
  const groupOf = (c: StatementColumn): WidthGroup => (c.kind === 'total' ? 'total' : 'period');
  const widthOf = (g: WidthGroup) => (w.widths[g] ? { width: `${w.widths[g]}px` } : undefined);
  const headings = columns.map(headingsOver);
  const heads = headCells(headings.map((hs) => hs.map((h) => h.key)));
  const grouped = heads.length > 1;
  /* The Settlement / Deposit look (owner 2026-11-10: 做好看一点, on the mock): every other
     month on a faint band, the newest first, so a figure reads against its own month; a
     faint dashed rule inside a heading, a firm one where it ends. Under two headings (owner
     2026-12-28, the month over its Actual, Upcoming …) the month's end is the firmest. */
  const topOf = (c: StatementColumn): string => headingsOver(c).at(0)?.key ?? '';
  const bandOf = new Map<string, boolean>();
  for (const top of columns.map(topOf)) if (top && !bandOf.has(top)) bandOf.set(top, bandOf.size % 2 === 0);
  const banded = (c: StatementColumn): boolean => bandOf.get(topOf(c)) ?? false;
  const rules = (ci: number): string => {
    const own = headings[ci]!;
    const next = headings.at(ci + 1);
    if (!next) return '';
    if (own.length === 0) return s.colRule;
    const shared = own.filter((h, level) => next[level]?.key === h.key).length;
    if (shared === own.length) return s.partRule;
    return `${s.colRule} ${own.length > 1 && shared === 0 ? s.monthRule : s.groupRule}`;
  };
  const columnName = (c: StatementColumn, across: boolean): string => {
    const heading = headingWords(c);
    return heading ? (across ? heading : `${heading} ${c.label}`) : c.label;
  };

  const rowClass = (l: StatementLine): string => {
    if (l.id === finalId) return s.rowFinal;
    if (strongIds?.has(l.id)) return s.rowStrong;
    switch (l.kind) {
      case 'block': return s.rowBlock;
      case 'category': return s.rowCategory;
      case 'total': return s.rowSubtotal;
      case 'net': return s.rowStrong;
      case 'unassigned':
      case 'memo': return s.rowMuted;
      default: return s.rowAccount;
    }
  };

  const handle = (group: WidthGroup) => (
    <span
      className={s.handle}
      role="separator"
      aria-orientation="vertical"
      title="Drag to resize · double-click to reset"
      onMouseDown={(e) => w.startResize(group, e)}
      onDoubleClick={() => w.reset(group)}
    />
  );

  const table = (
    <div className={s.card}>
      <div
        className={s.scroll}
        ref={wrapRef}
        {...returnBox(widthsKey)}
        style={room ? ({ '--st-visible': `${room.visible}px`, '--st-name': `${room.name}px` } as React.CSSProperties) : undefined}
      >
        <table className={[s.table, grouped ? s.tableGrouped : '', w.widths.acc ? s.tableWrapNames : ''].join(' ')} aria-label={ariaLabel}>
          <colgroup>
            <col style={widthOf('acc')} />
            {columns.map((c) => <col key={c.key} style={widthOf(groupOf(c))} />)}
          </colgroup>
          <thead>
            {heads.map((cells, level) => (
              <tr key={level}>
                {level === 0 && (
                  <th scope="col" ref={nameRef} className={s.headName} rowSpan={grouped ? heads.length : undefined}>
                    <span className={s.headNameText}>{head}</span>
                    {handle('acc')}
                  </th>
                )}
                {cells.map((cell, i) => {
                  if (!cell) return null;
                  const c = columns[i]!;
                  const band = banded(c) ? s.band : '';
                  if (!cell.own) {
                    const h = headings[i]![level]!;
                    const outer = level === 0;
                    return (
                      <th key={`group:${h.key}`} scope="colgroup" colSpan={cell.across} data-group={h.key} data-tint={outer ? undefined : c.tint}
                        className={[s.headCell, outer ? s.headGroup : s.headKind, rules(i + cell.across - 1), band].join(' ')}>
                        <span className={s.headInner}>
                          <span className={s.headLabel}>
                            {h.label}
                            {outer && <span className={s.headSub}>{h.sub ?? ''}</span>}
                          </span>
                        </span>
                      </th>
                    );
                  }
                  const under = level > 0;
                  return (
                    <th
                      key={c.key}
                      scope="col"
                      data-column={c.key}
                      data-tint={c.tint}
                      rowSpan={cell.down > 1 ? cell.down : undefined}
                      className={[s.headCell, under ? s.headPart : c.kind === 'total' ? s.colTotal : '', rules(i), band].join(' ')}
                    >
                      <span className={s.headInner}>
                        <span className={s.headLabel}>
                          {under && c.mark && <span className={s.mark} data-mark={c.mark} aria-hidden />}
                          {c.label}
                          {!under && <span className={s.headSub}>{c.sub ?? ''}</span>}
                        </span>
                        {c.pct && showPct && <span className={s.headPct}>%</span>}
                      </span>
                      {handle(groupOf(c))}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {totalsBelow(shown, lines, level, tree.open).map((l) => {
              const i = l.totalOf || l.bare ? lines.findIndex((x) => x.id === (l.totalOf ?? l.id)) : lines.indexOf(l);
              const sub = Boolean(l.totalOf);
              const own = sub ? lines[i]! : l;
              const folder = !sub && (l.kind === 'category' || l.kind === 'unassigned') && foldsChildren(lines, i);
              const open = folder && folderOpen(l, level, tree.open);
              const account = l.kind === 'row' && (drillRows === 'figures' || Boolean(l.code));
              const opensElsewhere = Boolean(onOpenRow) && account;
              const drillable = !onOpenRow && !l.bare && (account || (drillRows === 'figures' && (sub || l.kind === 'category' || l.kind === 'unassigned' || l.drill === true)));
              const drilled = drillable && room ? drill[own.id] : undefined;
              const drillCol = drilled && drilled !== ALL ? columns.find((c) => c.key === drilled) : undefined;
              const name = nameOf(l);
              const moves = !sub && heldRow(laid, l.id) !== null;
              const spans = l.kind === 'block' || l.bare ? undefined : l.spans;
              const covered = coveredBy(columns, spans);
              return (
                <Fragment key={l.id}>
                  <tr data-row={dropId(l)} data-kind={l.kind} data-depth={l.depth} className={rowClass(l)} onDoubleClick={opensElsewhere ? () => onOpenRow?.(l) : undefined}>
                    <th scope="row" className={moves ? `${s.name} ${s.moves}` : s.name} style={{ paddingLeft: padOf(l.depth) }} title={l.hint} draggable={moves || undefined}>
                      {moves && <span className={s.grip} aria-hidden><GripVertical size={12} strokeWidth={2} /></span>}
                      <span className={s.nameInner}>
                        {folder ? (
                          <button type="button" className={s.chev} aria-label={`${open ? 'Collapse' : 'Expand'} ${l.label}`} aria-expanded={open}
                            onClick={() => tree.toggle(l.id, open)}>
                            {open ? <ChevronDown size={12} strokeWidth={2} aria-hidden /> : <ChevronRight size={12} strokeWidth={2} aria-hidden />}
                          </button>
                        ) : l.depth > 0 ? <span className={s.leaf} aria-hidden /> : null}
                        {showCodes && l.code && l.kind !== 'block' && !accountCell && <span className={s.code}>{l.code}</span>}
                        {opensElsewhere ? (
                          <button type="button" className={s.nameBtn} title="Open its lines" onClick={() => onOpenRow?.(l)}>
                            {accountCell && l.code ? <AccountCell code={l.code} name={name} /> : name}
                          </button>
                        ) : account ? (
                          <button type="button" className={s.nameBtn} title="Its lines over the whole period"
                            aria-label={`Lines of ${l.label}`} aria-expanded={drilled === ALL} onClick={() => toggleDrill(l.id, ALL)}>
                            {name}
                          </button>
                        ) : folder ? (
                          <button type="button" className={s.nameBtn} aria-expanded={open} onClick={() => tree.toggle(l.id, open)}>{name}</button>
                        ) : <span className={s.nameText}>{name}</span>}
                        {l.caption && <span className={s.caption}>{l.caption}</span>}
                      </span>
                    </th>
                    {columns.map((c, ci) => {
                      if (covered.has(ci)) return null;
                      const across = Math.min(Math.max(1, spans?.[c.key] ?? 1), columns.length - ci);
                      const cell = l.kind === 'block' || l.bare ? undefined : l.cells[c.key];
                      const estimate = cell ? estimateOf?.(l, c) ?? null : null;
                      const cls = [
                        s.cell, c.kind === 'total' ? s.colTotal : '', rules(ci + across - 1), across > 1 ? s.cellAcross : '',
                        c.group ? s.cellPart : '', banded(c) && l.kind !== 'block' ? s.band : '', estimate ? s.estimate : '',
                      ].join(' ');
                      /* An empty cell stays blank (owner 2026-11-10 and 2026-11-27: the dashes made the
                         tables busy — on a by-month P&L "- -" filled two cells in five). */
                      if (!cell) return <td key={c.key} className={cls} data-tint={c.tint} colSpan={across > 1 ? across : undefined} />;
                      const text = fmt(cell.amountSen);
                      /* Owner 2026-12-22: a memo line without a % leaves its % blank, as on paper (the Settlement / Deposit reference line). */
                      const pct = c.pct && showPct ? (cell.pct === null && l.kind === 'memo' ? '' : fmtPct(cell.pct)) : null;
                      const opens = c.kind !== 'change' && c.noDrill !== true && (drillable || ((folder || sub) && onCategoryFigure))
                        && (figureOpens?.(own, c, across > 1) ?? true);
                      return (
                        <td key={c.key} className={cls} data-tint={c.tint} colSpan={across > 1 ? across : undefined} title={estimate ?? cell.title} data-estimate={estimate ? '' : undefined}>
                          <span className={s.cellInner}>
                            {opens ? (
                              <button
                                type="button"
                                className={s.figure}
                                aria-label={`${l.label} · ${columnName(c, across > 1)}`}
                                aria-pressed={drillable ? drilled === c.key : undefined}
                                onClick={() => (drillable ? toggleDrill(own.id, c.key) : onCategoryFigure?.(codesUnder(lines, i), c))}
                              >
                                {text}
                              </button>
                            ) : text}
                            {pct !== null && <span className={s.pct} data-pct>{pct}</span>}
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                  {drilled && renderLines && renderLines(own, drillCol ?? null, () => toggleDrill(own.id, drilled), columns.length + 1)}
                  {drilled && !renderLines && l.code && (
                    <AccountLinesRow
                      code={l.code}
                      title={`${l.code} ${name}`}
                      from={drillCol ? drillCol.from : span.from}
                      to={drillCol ? drillCol.to : span.to}
                      colSpan={columns.length + 1}
                      onClose={() => toggleDrill(own.id, drilled)}
                    />
                  )}
                  {noteAfter?.(l)}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {(note || drag || w.custom) && (
        <div className={s.foot}>
          <span className={s.footNote}>{drag && <span className={s.dragHint}>{drag.hint}</span>}{note}</span>
          {w.custom && <button type="button" className={s.resetLink} onClick={w.resetAll}>Reset column widths</button>}
        </div>
      )}
    </div>
  );
  return (
    <DragRows drag={drag} laid={laid} open={(id, depth) => folderOpen({ id, depth }, level, tree.open)} nameAt={nameAt}>
      {table}
    </DragRows>
  );
}

/** Under a cost of sales whose stock nobody has closed yet: what it was counted from, and that it can still move. */
export function StockNotClosed({ colSpan, countedOn }: { colSpan: number; countedOn: string | null }) {
  return (
    <tr className={s.noteRow}>
      <td colSpan={colSpan}>
        <div className={s.noteText}>Stock is not closed for this period yet. It is counted from what the shelves hold {countedOn ? `on ${countedOn}` : 'now'}, so cost and profit can still change.</div>
      </td>
    </tr>
  );
}

/** The table's shape while the statement loads: a header and rows the size of a statement. */
export function StatementSkeleton({ rows = 12, label = 'Loading the statement' }: { rows?: number; label?: string }) {
  return (
    <div className={s.card} aria-busy="true" aria-label={label}>
      <div className={s.skelHead}><span className={`skeleton ${s.skelBar}`} style={{ width: '22%' }} /></div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={s.skelRow}>
          <span className={`skeleton ${s.skelBar}`} style={{ width: `${30 + ((i * 17) % 28)}%` }} />
          <span className={`skeleton ${s.skelBar}`} style={{ width: '14%' }} />
        </div>
      ))}
    </div>
  );
}
