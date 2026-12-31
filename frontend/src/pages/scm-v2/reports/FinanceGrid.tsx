// ----------------------------------------------------------------------------
// FinanceGrid — the owner's "finance table" (2026-11-05: 「当我说 finance 每次用的
// table 时，都是 header 要能调，然后要整齐，能 right click header print 啊，column
// chooser 这些」), in the statement dress of the P&L / Cash Flow (Statement.module.css):
//   • a header edge drags to resize, a double-click auto-fits; a header drags to
//     MOVE its column; widths, order, hidden columns and frozen columns are kept
//     per table in this browser (a personal preference) — "Reset layout" restores;
//   • a right-click on a header: Print, sort, freeze, auto-fit, hide, and the
//     column chooser;
//   • figure headers centred, figures right-aligned with tabular digits, money as
//     1,234.56 / (1,234.56), a % beside when asked; nothing wraps — except the
//     second line a row asks for (Setup & Dismantle's venue and dates).
// Rows are a tree: a group folds; open, its total prints on its own row below,
// folded, on the title row. A figure may open a detail under the line it is on.
// The level buttons open the whole tree to a depth where the page has them (`fold`),
// and a figure may be boxes to type in (the Forecast P&L, owner 2026-12-21).
// Used by the Logistics cost views, the Department P&L's pages and the Forecast P&L.
// ----------------------------------------------------------------------------

import { useIsMobile } from '../../../mobile/useIsMobile';
import { FinanceGridPhone } from './FinanceGridPhone';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, GripVertical, Info } from 'lucide-react';
import { returnBox, useReturnState, useWhenChanged } from '../../../lib/returnState';
import { folderOpen } from '../../../vendor/scm/lib/report-layout';
import { headCells, headingsOf } from '../../../vendor/scm/lib/report-sheet';
import type { Level } from '../ReportLayoutTree';
import { pageFirst } from './pageFirst';
import { readGridLayout, writeGridLayout } from './reportPrefs';
import s from './FinanceGrid.module.css';
import type { ColumnTint } from './statementColumns';
import { printFrameAs } from '../../../lib/printFrame';

export type GridKind = 'money' | 'int' | 'pct' | 'text' | 'center';
/** A column. `group`: the heading it shares with those beside it; `over`: the one above that, a month's over its showrooms
    (owner 2026-12-29), whose name stays in sight while its columns go by. `noPct`: its figures are a % of nothing. */
export type GridColumn = {
  key: string; label: string;
  sub?: string;
  group?: string;
  over?: string;
  kind: GridKind;
  noPct?: boolean;
  width: number;
  total?: boolean;
  edge?: boolean;
  softEdge?: boolean;
  widthKey?: string;
  tools?: ReactNode;
  tint?: ColumnTint;
};
/** A list's own cell: what it shows, how it sorts and prints. */
export type GridNode = { node: ReactNode; sort?: number | string; text?: string; title?: string };
/** A figure in a dress of its own: `sen` is the figure itself (sorted by, in the files, what its % is of), `look` how it reads
    beside the others, `title` its words on hover, `boxes` the boxes it is typed in, in place of its print. */
export type GridFigure = { sen: number | null; look: 'average' | 'typed' | null; title: string | null; boxes: ReactNode | null };
export type GridValue = number | null | GridNode | GridFigure | undefined;
export type GridRowKind = 'row' | 'group' | 'block' | 'sub' | 'strong' | 'final' | 'ratio' | 'warn' | 'check' | 'bad';
/** A row, or a group with its `kids` (`totalLabel`: its total row's name while it stands open, null for none, its one row
    printing the same). `under`: rows of its own one step in, under a line that keeps its figures; the page opens and closes
    them with what stands before the name (`lead`). `screenOnly`: in no file and not on the printed table. `moves`: the page
    lets it be dragged by its name to another place (DragRows.tsx), as long as the table is not sorted. */
export type GridRow = {
  id: string;
  label: string;
  cap?: string | null;
  capBelow?: boolean;
  kind?: GridRowKind;
  cells: Record<string, GridValue>;
  pct?: Record<string, number | null | undefined>;
  int?: boolean;
  isPct?: boolean;
  zeroShows?: boolean;
  kids?: GridRow[];
  totalLabel?: string | null;
  closedAtFirst?: boolean;
  under?: GridRow[];
  lead?: ReactNode;
  screenOnly?: boolean;
  moves?: true;
  span?: boolean;
  detail?: (colKey: string, close: () => void) => ReactNode | null;
  /** The hover text of each column whose figure holds an estimate (owner 2026-12-02); such a cell is shaded. */
  estimate?: Record<string, string>;
};

/** Which groups stand open: the level the whole table is opened to, and what was opened or closed by hand past it
    (useReportTree). Null on a table without levels, where every group stands open until it is closed. */
export type GridFold = { level: Level; open: Readonly<Record<string, boolean>>; toggle: (id: string, openNow: boolean) => void };

/** A touch screen narrower than this reads the table as FinanceGridPhone.tsx draws it: no widths, no menus, nothing dragged. */
export const GRID_PHONE_WIDTH = 700;
/** How far from the row's edge a name of this depth begins. */
export const gridNameAt = (depth: number): number => 16 + depth * 18;
const NAME = '__name';
const isNode = (v: GridValue): v is GridNode => v != null && typeof v === 'object' && 'node' in v;
const isDressed = (v: GridValue): v is GridFigure => v != null && typeof v === 'object' && 'sen' in v;
/** A cell's figure, whatever its dress; null for a list's own cell and an empty one. */
export const figureIn = (v: GridValue): number | null => (isDressed(v) ? v.sen : v == null || isNode(v) ? null : v);
const typedInto = (r: GridRow): boolean => Object.values(r.cells).some((v) => isDressed(v) && v.boxes != null);
const anyTypedInto = (rows: readonly GridRow[]): boolean => rows.some((r) => typedInto(r) || anyTypedInto(r.kids ?? []) || anyTypedInto(r.under ?? []));
const isFigure = (k: GridKind) => k === 'money' || k === 'int' || k === 'pct';
const columnName = (c: GridColumn): string => [...headingsOf(c), c.label].join(' · ');

export const fmtMoney = (sen: number): string => {
  const text = (Math.abs(sen) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return sen < 0 ? `(${text})` : text;
};
/** A % as it stands beside its figure. */
export const fmtPctBeside = (p: number): string => (p < 0 ? `(${Math.abs(p).toFixed(1)}%)` : `${p.toFixed(1)}%`);

/** A cell's printed text: money, a count, a %, or a dash. */
export function cellText(given: GridValue, kind: GridKind, row: Pick<GridRow, 'int' | 'isPct' | 'zeroShows'>): string | null {
  if (isNode(given)) return given.text ?? null;
  const v = figureIn(given);
  if (v == null) return null;
  if (row.int || kind === 'int') return v.toLocaleString('en-US');
  if (row.isPct || kind === 'pct') return `${v.toFixed(1)}%`;
  if (v === 0 && !row.zeroShows) return null;
  return fmtMoney(v);
}

type Layout = { w: Record<string, number>; order: string[]; hidden: string[]; freeze: number };
const EMPTY: Layout = { w: {}, order: [], hidden: [], freeze: 0 };
function readLayout(key: string): Layout {
  const j = readGridLayout(key);
  if (!j || typeof j !== 'object') return EMPTY;
  const l = j as Partial<Layout>;
  return {
    w: l.w && typeof l.w === 'object' ? l.w : {},
    order: Array.isArray(l.order) ? l.order : [],
    hidden: Array.isArray(l.hidden) ? l.hidden : [],
    freeze: typeof l.freeze === 'number' ? l.freeze : 0,
  };
}
function writeLayout(key: string, l: Layout) {
  const empty = Object.keys(l.w).length === 0 && l.order.length === 0 && l.hidden.length === 0 && l.freeze === 0;
  writeGridLayout(key, empty ? null : l);
}

function sortRows(rows: GridRow[], key: string, dir: 1 | -1, kindOf: (k: string) => GridKind | 'name'): GridRow[] {
  const movable = (r: GridRow) => r.kind == null || r.kind === 'row' || r.kind === 'group';
  const val = (r: GridRow): number | string => {
    if (key === NAME) return r.label.toLowerCase();
    const v = r.cells[key];
    if (isNode(v)) return v.sort ?? v.text ?? '';
    return figureIn(v) ?? (kindOf(key) === 'text' ? '' : Number.NEGATIVE_INFINITY);
  };
  const slots = rows.map((r, i) => (movable(r) ? i : -1)).filter((i) => i >= 0);
  const sorted = slots.map((i) => rows[i]!).sort((a, b) => {
    const x = val(a); const y = val(b);
    return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * dir;
  });
  const out = [...rows];
  slots.forEach((slot, i) => { out[slot] = sorted[i]!; });
  return out.map((r) => (r.kids ? { ...r, kids: sortRows(r.kids, key, dir, kindOf) } : r));
}

type Menu = { x: number; y: number; key: string };

export function FinanceGrid({ layoutKey, nameColumn, columns, rows, fold, showPct = false, title, subtitle, ariaLabel, foot, drillKey }: {
  layoutKey: string;
  nameColumn: { label: string; width: number } | null;
  columns: GridColumn[];
  rows: GridRow[];
  fold: GridFold | null;
  showPct?: boolean;
  title: string;
  subtitle?: string;
  ariaLabel: string;
  foot?: ReactNode;
  drillKey?: string;
}) {
  const [layout, setLayout] = useState<Layout>(() => readLayout(layoutKey));
  useEffect(() => { setLayout(readLayout(layoutKey)); }, [layoutKey]);
  const save = useCallback((next: Layout | ((l: Layout) => Layout)) => setLayout((prev) => {
    const l = typeof next === 'function' ? next(prev) : next;
    writeLayout(layoutKey, l);
    return l;
  }), [layoutKey]);

  const phone = useIsMobile(GRID_PHONE_WIDTH);
  const [closed, setClosed] = useReturnState<Set<string>>(`closed:${layoutKey}`, new Set());
  const [sort, setSort] = useReturnState<{ key: string; dir: 1 | -1 } | null>(`sort:${layoutKey}`, null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [drill, setDrill] = useReturnState<{ row: string; col: string; at: 'title' | 'total' } | null>(`drill:${layoutKey}`, null);
  const closeDrill = useCallback(() => setDrill(null), [setDrill]);
  const [dropAt, setDropAt] = useState<string | null>(null);
  useWhenChanged(drillKey ?? '', () => { setDrill(null); setClosed(new Set()); });
  const tableRef = useRef<HTMLTableElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const measure = () => setVisible(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const resizing = useRef(false);
  const dragKey = useRef<string | null>(null);

  const ordered = useMemo(() => {
    const byKey = new Map(columns.map((c) => [c.key, c] as const));
    const known = layout.order.filter((k) => byKey.has(k));
    const rest = columns.map((c) => c.key).filter((k) => !known.includes(k));
    const keys = [...known];
    for (const k of rest) {
      const i = columns.findIndex((c) => c.key === k);
      const after = columns.slice(0, i).map((c) => c.key).reverse().find((x) => keys.includes(x));
      keys.splice(after ? keys.indexOf(after) + 1 : 0, 0, k);
    }
    return keys.map((k) => byKey.get(k)!);
  }, [columns, layout.order]);
  const shown = ordered.filter((c) => !layout.hidden.includes(c.key));
  const headStays = shown.some((c) => c.over);
  useEffect(() => (headStays && scrollRef.current ? pageFirst(scrollRef.current) : undefined), [headStays, phone]);
  const widthName = (key: string): string => columns.find((c) => c.key === key)?.widthKey ?? key;
  const widthOf = (key: string, fallback: number) => layout.w[widthName(key)] ?? fallback;
  const kindOf = (key: string): GridKind | 'name' => (key === NAME ? 'name' : columns.find((c) => c.key === key)?.kind ?? 'text');
  const pctOn = showPct;

  const frozenKeys = shown.slice(0, layout.freeze).map((c) => c.key);
  const leftOf = new Map<string, number>();
  let frozenWidth = nameColumn ? widthOf(NAME, nameColumn.width) : 0;
  for (const k of frozenKeys) { leftOf.set(k, frozenWidth); frozenWidth += widthOf(k, columns.find((c) => c.key === k)!.width); }
  const lastFrozen = frozenKeys.at(-1) ?? (nameColumn ? NAME : null);
  const frozenStyle = (key: string): { cls: string; style?: CSSProperties } => {
    if (key === NAME) return { cls: `${s.frozen} ${lastFrozen === NAME ? s.frozenLast : ''}`, style: { left: 0 } };
    if (!leftOf.has(key)) return { cls: '' };
    return { cls: `${s.frozen} ${lastFrozen === key ? s.frozenLast : ''}`, style: { left: leftOf.get(key) } };
  };

  const startResize = (key: string, fallback: number, e: ReactPointerEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    resizing.current = true;
    const startX = e.clientX;
    const startW = widthOf(key, fallback);
    const min = key === NAME ? 140 : 56;
    const before = document.body.style.userSelect;
    document.body.style.userSelect = 'none';
    const move = (ev: PointerEvent) => {
      const w = Math.min(900, Math.max(min, Math.round(startW + ev.clientX - startX)));
      setLayout((l) => ({ ...l, w: { ...l.w, [widthName(key)]: w } }));
    };
    const up = () => {
      document.body.style.userSelect = before;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      resizing.current = false;
      setLayout((l) => { writeLayout(layoutKey, l); return l; });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const fitWidth = (key: string): number | null => {
    const t = tableRef.current;
    if (!t) return null;
    let max = 0;
    t.querySelectorAll<HTMLElement>(`[data-col="${CSS.escape(key)}"] [data-fit]`).forEach((el) => { max = Math.max(max, el.scrollWidth); });
    return max > 0 ? Math.min(900, max + (key === NAME ? 34 : 22)) : null;
  };
  const autoFit = (keys: string[]) => save((l) => {
    const fits: Record<string, number> = {};
    for (const k of keys) { const px = fitWidth(k); if (px) fits[widthName(k)] = Math.max(px, fits[widthName(k)] ?? 0); }
    return { ...l, w: { ...l.w, ...fits } };
  });

  const onDragStart = (key: string) => (e: DragEvent<HTMLTableCellElement>) => {
    if (resizing.current) { e.preventDefault(); return; }
    dragKey.current = key;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', key);
  };
  const onDragOver = (key: string) => (e: DragEvent<HTMLTableCellElement>) => {
    if (!dragKey.current || dragKey.current === key) return;
    e.preventDefault();
    setDropAt(key);
  };
  const onDrop = (key: string) => (e: DragEvent<HTMLTableCellElement>) => {
    e.preventDefault();
    const from = dragKey.current;
    dragKey.current = null;
    setDropAt(null);
    if (!from || from === key) return;
    const keys = ordered.map((c) => c.key).filter((k) => k !== from);
    keys.splice(keys.indexOf(key), 0, from);
    save((l) => ({ ...l, order: keys }));
  };

  const print = () => {
    const t = tableRef.current;
    if (!t) return;
    const clone = t.cloneNode(true) as HTMLTableElement;
    const src = t.querySelectorAll<HTMLElement>('th, td');
    clone.querySelectorAll<HTMLElement>('th, td').forEach((el, i) => {
      const cs = getComputedStyle(src[i]!);
      el.setAttribute('style', `text-align:${cs.textAlign};font-weight:${cs.fontWeight};font-style:${cs.fontStyle};background:${cs.backgroundColor};padding:3px 8px;border-bottom:1px solid #e3e6e0;white-space:nowrap`);
    });
    const boxes = t.querySelectorAll('input');
    clone.querySelectorAll('input').forEach((el, i) => {
      const box = boxes[i]!;
      if (box.type === 'text') el.replaceWith(`${box.value || box.placeholder} `); else el.remove();
    });
    clone.querySelectorAll('[data-screen], button[aria-label^="Open"], button[aria-label^="Close"]').forEach((el) => el.remove());
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
    document.body.appendChild(frame);
    const doc = frame.contentDocument!;
    const esc = (x: string) => x.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]!));
    doc.open();
    doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
      @page { size: landscape; margin: 12mm; } body { font: 11px 'IBM Plex Sans', system-ui, sans-serif; color: #11140f; }
      h1 { font-size: 15px; margin: 0 0 2px; } p { margin: 0 0 10px; color: #5f6459; }
      table { border-collapse: collapse; font-variant-numeric: tabular-nums; } colgroup { display: none; }
    </style></head><body><h1>${esc(title)}</h1>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}${clone.outerHTML}</body></html>`);
    doc.close();
    printFrameAs(frame, title);
    setTimeout(() => frame.remove(), 1000);
  };

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e.type === 'mousedown' && (e.target as HTMLElement).closest(`.${s.menu}`)) return;
      setMenu(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    window.addEventListener('scroll', close, true);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', close); window.removeEventListener('scroll', close, true); };
  }, [menu]);
  const openMenu = (key: string) => (e: ReactMouseEvent) => {
    e.preventDefault();
    setMenu({ x: Math.min(e.clientX, window.innerWidth - 230), y: Math.min(e.clientY, window.innerHeight - 320), key });
  };
  const act = (f: () => void) => () => { f(); setMenu(null); };

  const tree = useMemo(() => (sort ? sortRows(rows, sort.key, sort.dir, kindOf) : rows), [rows, sort]); // eslint-disable-line react-hooks/exhaustive-deps -- kindOf reads the same columns
  const isOpen = (r: GridRow, depth: number) => (fold ? folderOpen({ id: r.id, depth }, fold.level, fold.open) : r.closedAtFirst ? closed.has(r.id) : !closed.has(r.id));
  const toggle = (id: string, openNow: boolean) => {
    if (fold) fold.toggle(id, openNow);
    else setClosed((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    setDrill((d) => (d?.row === id ? null : d));
  };
  const typing = useMemo(() => anyTypedInto(rows), [rows]);
  const colCount = shown.length + (nameColumn ? 1 : 0);

  const rowClass = (k: GridRowKind | undefined): string => ({
    row: s.rowPlain, group: s.rowGroup, block: s.rowBlock, sub: s.rowSub, strong: s.rowStrong, final: s.rowFinal,
    ratio: s.rowRatio, warn: s.rowWarn, check: s.rowCheck, bad: s.rowBad,
  }[k ?? 'row']);

  const body: ReactNode[] = [];
  const times = new Map<string, number>();
  const rowKey = (key: string): string => {
    const n = times.get(key) ?? 0;
    times.set(key, n + 1);
    return n === 0 ? key : `${key}|${n}`;
  };
  const line = (r: GridRow, depth: number, label: string, kind: GridRowKind | undefined, withValues: boolean, isTitle: boolean) => {
    const open = r.kids ? isOpen(r, depth) : false;
    const at = isTitle ? 'title' as const : 'total' as const;
    const boxed = isTitle && typedInto(r);
    const nameCell = (span: number) => {
      const fz = frozenStyle(NAME);
      const two = r.capBelow && r.cap && isTitle;
      const moves = r.moves && isTitle && !sort;
      return (
        <td key={NAME} data-col={NAME} colSpan={span > 1 ? span : undefined} className={`${s.cell} ${s.name} ${fz.cls} ${moves ? s.moves : ''}`} style={{ ...fz.style, paddingLeft: gridNameAt(depth) }}
          draggable={moves}>
          {moves && <span className={s.grip} data-screen="" aria-hidden><GripVertical size={12} strokeWidth={2} /></span>}
          <span className={s.nameInner}>
            {r.kids && isTitle ? (
              <button type="button" className={s.chev} aria-expanded={open} aria-label={`${open ? 'Close' : 'Open'} ${r.label}`} onClick={() => toggle(r.id, open)}>
                {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>
            ) : <span className={s.leaf} data-screen={r.lead ? '' : undefined}>{isTitle ? r.lead : null}</span>}
            <span className={`${s.nameText} ${two ? s.nameTwo : ''}`} data-fit>
              <span title={label}>{label}</span>
              {r.cap && isTitle && <span className={s.cap} title={r.cap}>{r.cap}</span>}
            </span>
          </span>
        </td>
      );
    };
    const cells: ReactNode[] = [];
    let skip = 0;
    if (nameColumn) cells.push(nameCell(1));
    else if (r.span || kind === 'block') {
      const first = kind === 'block' ? shown.length : Math.max(1, shown.findIndex((c) => r.cells[c.key] !== undefined));
      skip = first < 0 ? shown.length : first;
      cells.push(<td key="span" colSpan={skip} className={`${s.cell} ${s.cellText}`}><span className={s.inner} data-fit>{label}</span></td>);
    }
    shown.slice(skip).forEach((c) => {
      const fz = frozenStyle(c.key);
      const v = withValues ? r.cells[c.key] : undefined;
      const dress = isDressed(v) ? v : null;
      const cls = [
        s.cell, c.kind === 'text' ? s.cellText : c.kind === 'center' ? s.cellCenter : '', c.total ? s.colTotal : '', c.edge ? s.colEdge : c.softEdge ? s.colSoftEdge : '',
        dress?.boxes != null ? s.typeCell : dress?.look === 'average' ? s.lookAverage : dress?.look === 'typed' ? s.lookTyped : '', fz.cls,
      ].join(' ');
      const estimate = withValues ? r.estimate?.[c.key] ?? null : null;
      const column = columnName(c);
      const pctHere = pctOn && isFigure(c.kind) && !c.noPct;
      const opens = withValues && r.detail != null && r.detail(c.key, closeDrill) != null;
      const pressed = drill?.row === r.id && drill.col === c.key && drill.at === at;
      const press = () => setDrill(pressed ? null : { row: r.id, col: c.key, at });
      let inner: ReactNode;
      if (isNode(v)) inner = <span className={s.inner} data-fit title={v.title}>{v.node}</span>;
      else if (dress?.boxes != null) {
        inner = (
          <span className={s.boxes} data-fit>
            {opens && (
              <button type="button" className={s.source} tabIndex={-1} data-screen="" aria-pressed={pressed} aria-label={`Where ${label}, ${column} comes from`}
                title="Where it comes from" onClick={press}><Info size={12} strokeWidth={2} aria-hidden /></button>
            )}
            {dress.boxes}
          </span>
        );
      } else {
        const text = withValues ? cellText(v, c.kind, r) : null;
        /* An empty cell stays blank (owner 2026-11-27: the dashes made the tables busy). */
        const fig = text ?? '';
        const shownFig = text != null && opens ? (
          <button type="button" className={s.figure} tabIndex={boxed ? -1 : undefined} aria-pressed={pressed} onClick={press}>{fig}</button>
        ) : fig;
        const p = withValues && pctHere ? r.pct?.[c.key] : undefined;
        inner = pctHere ? (
          <span className={s.cv} data-fit><span>{shownFig}</span><span className={s.pct}>{p == null || text == null ? '' : fmtPctBeside(p)}</span></span>
        ) : <span className={s.inner} data-fit>{shownFig}</span>;
      }
      cells.push(
        <td key={c.key} data-col={c.key} data-tint={c.tint} data-column={dress?.boxes != null ? column : undefined} className={estimate ? `${cls} ${s.estimate}` : cls} style={fz.style}
          title={estimate ?? dress?.title ?? undefined} data-estimate={estimate ? '' : undefined}>{inner}</td>,
      );
    });
    body.push(<tr key={rowKey(`${r.id}|${at}`)} className={rowClass(kind)} data-row={isTitle ? r.id : `total:${r.id}`} data-screen={r.screenOnly ? '' : undefined}>{cells}</tr>);
    if (visible !== null && drill?.row === r.id && drill.at === at && r.detail) {
      const d = r.detail(drill.col, closeDrill);
      if (d != null) body.push(<tr key={rowKey(`${r.id}|${at}|detail`)} className={s.detailRow}><td colSpan={colCount}><div className={s.detail}>{d}</div></td></tr>);
    }
  };
  const walk = (list: GridRow[], depth: number) => {
    for (const r of list) {
      if (r.kids) {
        const open = isOpen(r, depth);
        line(r, depth, r.label, depth === 0 ? (r.kind ?? 'block') : (r.kind ?? 'group'), !open, true);
        if (open) {
          walk(r.kids, depth + 1);
          if (r.totalLabel !== null) line(r, depth, r.totalLabel ?? `Total ${r.label}`, depth === 0 ? 'strong' : 'sub', true, false);
        }
      } else {
        line(r, depth, r.label, r.kind, true, true);
        if (r.under) walk(r.under, depth + 1);
      }
    }
  };
  walk(tree, 0);

  const headings = shown.map(headingsOf);
  const heads = headCells(headings);
  const headCell = (c: GridColumn, rowSpan?: number) => {
    const fz = frozenStyle(c.key);
    const cls = [s.head, c.kind === 'text' ? s.headText : '', c.total ? s.headTotal : '', c.edge ? s.colEdge : c.softEdge ? s.colSoftEdge : '', dropAt === c.key ? s.dropBefore : '', fz.cls].join(' ');
    return (
      <th key={c.key} data-col={c.key} data-tint={c.tint} rowSpan={rowSpan} className={cls} style={fz.style} draggable
        onDragStart={onDragStart(c.key)} onDragOver={onDragOver(c.key)} onDragLeave={() => setDropAt(null)} onDrop={onDrop(c.key)}
        onDragEnd={() => { dragKey.current = null; setDropAt(null); }} onContextMenu={openMenu(c.key)} title="Drag to move · right-click for more">
        <span data-fit>{c.label}{sort?.key === c.key && <span className={s.sortMark}>{sort.dir === 1 ? '▲' : '▼'}</span>}</span>
        {c.sub && <span className={s.headSub}>{c.sub}{c.tools && <span className={s.headBeside} data-screen="">{c.tools}</span>}</span>}
        {!c.sub && c.tools && <span className={s.headTools} data-screen="">{c.tools}</span>}
        <span className={s.handle} aria-hidden onPointerDown={(e) => startResize(c.key, c.width, e)} onDoubleClick={() => autoFit([c.key])} />
      </th>
    );
  };
  const nameHead = nameColumn && (() => {
    const fz = frozenStyle(NAME);
    return (
      <th key={NAME} data-col={NAME} rowSpan={heads.length > 1 ? heads.length : undefined} className={`${s.head} ${s.headText} ${fz.cls}`} style={{ ...fz.style, paddingLeft: 16 }} onContextMenu={openMenu(NAME)}>
        <span data-fit>{nameColumn.label}{sort?.key === NAME && <span className={s.sortMark}>{sort.dir === 1 ? '▲' : '▼'}</span>}</span>
        <span className={s.handle} aria-hidden onPointerDown={(e) => startResize(NAME, nameColumn.width, e)} onDoubleClick={() => autoFit([NAME])} />
      </th>
    );
  })();
  const heading = (i: number, level: number, across: number) => {
    const last = shown[i + across - 1]!;
    const text = headings[i]![level]!;
    const cls = [s.head, s.headGroup, level === 0 || last.edge ? s.colEdge : s.colSoftEdge, level > 0 && last.total ? s.headTotal : null, last.over ? s.headWide : null].filter(Boolean).join(' ');
    return <th key={`g${level}:${i}`} colSpan={across} className={cls}>{last.over ? <span>{text}</span> : text}</th>;
  };

  const widths = [...(nameColumn ? [widthOf(NAME, nameColumn.width)] : []), ...shown.map((c) => widthOf(c.key, c.width))];
  const custom = Object.keys(layout.w).length > 0 || layout.order.length > 0 || layout.hidden.length > 0 || layout.freeze > 0;
  const menuCol = menu ? (menu.key === NAME ? null : columns.find((c) => c.key === menu.key) ?? null) : null;
  const menuIndex = menuCol ? shown.findIndex((c) => c.key === menuCol.key) : -1;

  if (phone) {
    return (
      <section className={s.card} aria-label={ariaLabel}>
        <FinanceGridPhone layoutKey={layoutKey} columns={shown} rows={tree} isOpen={isOpen} toggle={toggle} showPct={showPct} />
        {foot && <div className={s.foot}>{foot}</div>}
      </section>
    );
  }

  const under = (
    <div className={s.foot}>
      {foot}
      <span>Drag a header edge to set its width, drag a header to move it; right-click a header for print, columns, sort and freeze.</span>
      {custom && <button type="button" className={s.reset} onClick={() => save(EMPTY)}>Reset layout</button>}
    </div>
  );

  return (
    <section className={s.card} aria-label={ariaLabel}>
      <div className={headStays ? `${s.scroll} ${s.headStays}` : s.scroll} ref={scrollRef} {...returnBox(layoutKey)} style={{ scrollPaddingLeft: frozenWidth + 8, '--fg-frozen': `${frozenWidth}px`, ...(visible ? { '--fg-visible': `${visible}px` } : {}) } as CSSProperties}>
        <table ref={tableRef} className={`${s.table} ${typing ? s.typed : ''}`} style={{ width: widths.reduce((a, b) => a + b, 0) }} aria-label={ariaLabel}>
          <colgroup>{widths.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
          <thead>
            {heads.map((cells, level) => (
              <tr key={level}>
                {level === 0 && nameHead}
                {cells.map((cell, i) => cell && (cell.own ? headCell(shown[i]!, cell.down > 1 ? cell.down : undefined) : heading(i, level, cell.across)))}
              </tr>
            ))}
          </thead>
          <tbody>{body}</tbody>
        </table>
        {headStays && under}
      </div>
      {!headStays && under}

      {menu && (
        <div className={s.menu} role="menu" style={{ left: menu.x, top: menu.y }} aria-label="Column menu">
          <button type="button" role="menuitem" className={s.menuItem} onClick={act(print)}>Print table</button>
          <div className={s.menuSep} />
          <button type="button" role="menuitem" className={s.menuItem} onClick={act(() => setSort({ key: menu.key, dir: 1 }))}>Sort ascending</button>
          <button type="button" role="menuitem" className={s.menuItem} onClick={act(() => setSort({ key: menu.key, dir: -1 }))}>Sort descending</button>
          <button type="button" role="menuitem" className={s.menuItem} disabled={!sort} onClick={act(() => setSort(null))}>Clear sort</button>
          <div className={s.menuSep} />
          {menuCol && (
            <button type="button" role="menuitem" className={s.menuItem}
              onClick={act(() => save((l) => ({ ...l, freeze: l.freeze === menuIndex + 1 ? 0 : menuIndex + 1 })))}>
              {layout.freeze === menuIndex + 1 ? 'Unfreeze columns' : 'Freeze up to this column'}
            </button>
          )}
          {layout.freeze > 0 && (!menuCol || layout.freeze !== menuIndex + 1) && (
            <button type="button" role="menuitem" className={s.menuItem} onClick={act(() => save((l) => ({ ...l, freeze: 0 })))}>Unfreeze columns</button>
          )}
          <button type="button" role="menuitem" className={s.menuItem} onClick={act(() => autoFit([menu.key]))}>Auto-fit this column</button>
          <button type="button" role="menuitem" className={s.menuItem} onClick={act(() => autoFit([...(nameColumn ? [NAME] : []), ...shown.map((c) => c.key)]))}>Auto-fit all columns</button>
          {menuCol && (
            <button type="button" role="menuitem" className={s.menuItem} disabled={shown.length <= 1}
              onClick={act(() => save((l) => ({ ...l, hidden: [...l.hidden, menuCol.key] })))}>Hide this column</button>
          )}
          <div className={s.menuSep} />
          <div className={s.menuTitle}>Columns</div>
          {ordered.map((c) => {
            const on = !layout.hidden.includes(c.key);
            return (
              <label key={c.key} className={s.menuItem}>
                <input type="checkbox" className={s.menuCheck} checked={on} disabled={on && shown.length <= 1}
                  onChange={() => save((l) => ({ ...l, hidden: on ? [...l.hidden, c.key] : l.hidden.filter((k) => k !== c.key) }))} />
                {columnName(c)}
              </label>
            );
          })}
          {custom && (
            <>
              <div className={s.menuSep} />
              <button type="button" role="menuitem" className={s.menuItem} onClick={act(() => save(EMPTY))}>Reset layout</button>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** Pills and flags for a list's cells. */
export const gridPill = (text: string, alt = false): GridNode => ({ node: <span className={`${s.pill} ${alt ? s.pillAlt : ''}`}>{text}</span>, text, sort: text });
export const gridFlag = (text: string): GridNode => ({ node: <span className={s.flag}>{text}</span>, text, sort: text });
export const gridMuted = s.muted;
export const gridTick = s.tick;
