import { Fragment, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, ArrowDownUp } from "lucide-react";
import { cn } from "../../lib/utils";
import { useSmallViewport } from "../../hooks/useSmallViewport";
import { SELECT_CLS, SortTh, Td, Th, type SortState } from "./OverviewKit";

export type FigurePlace = "name" | "main" | "line" | "more" | "off";

export interface Figure<R> {
  k: string;
  label: string;
  cell: (row: R) => ReactNode;
  phone: FigurePlace;
  left?: boolean;
  tone?: (row: R) => string;
  plain?: (row: R) => ReactNode;
  say?: (row: R) => ReactNode;
  total?: ReactNode;
  sortable?: boolean;
  wide?: boolean;
}

export interface FigureSort { state: SortState; onSort: (k: string) => void }

const FIRST = 8;
const NEXT = 50;

export function FigureTable<R>({ rows, figures, rowKey, onRow, rowAction, rowClass, sort, height, empty, first = FIRST, headless = false, under }: {
  rows: readonly R[];
  figures: ReadonlyArray<Figure<R>>;
  rowKey: (row: R, index: number) => string;
  onRow: ((row: R) => void) | null;
  rowAction: string | null;
  rowClass?: (row: R) => string;
  sort: FigureSort | null;
  height?: number;
  empty: string;
  first?: number;
  headless?: boolean;
  under?: (row: R) => readonly R[];
}) {
  const small = useSmallViewport();
  const [openRow, setOpenRow] = useState<string | null>(null);
  if (rows.length === 0) return <p className="py-2 text-[12.5px] text-ink-muted">{empty}</p>;
  if (small) return <PhoneRows rows={rows} figures={figures} rowKey={rowKey} onRow={onRow} rowAction={rowAction} rowClass={rowClass} sort={sort} first={first} headless={headless} under={under} />;
  const hasTotal = figures.some((f) => f.total !== undefined);
  return (
    <div className={height ? "overflow-auto" : "overflow-x-auto"} style={height ? { maxHeight: height } : undefined}>
      <table className="w-full border-collapse">
        <thead className={height ? "sticky top-0 bg-surface" : ""}>
          <tr>{figures.map((f) => (sort && f.sortable !== false
            ? <SortTh key={f.k} left={f.left} k={f.k} sort={sort.state} onSort={sort.onSort}>{f.label}</SortTh>
            : <Th key={f.k} left={f.left}>{f.label}</Th>))}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const id = rowKey(r, i);
            const isOpen = under != null && openRow === id;
            const act = under ? () => setOpenRow(isOpen ? null : id) : onRow ? () => onRow(r) : undefined;
            return (
              <Fragment key={id}>
                <tr onClick={act} aria-expanded={under ? isOpen : undefined} className={cn(act && "cursor-pointer hover:bg-surface-2/50", isOpen && "bg-primary-soft/50", rowClass?.(r))}>
                  {figures.map((f, n) => <Td key={f.k} left={f.left} className={f.tone?.(r) ?? ""}>{under && n === 0 && <span aria-hidden className="mr-1 text-ink-muted">{isOpen ? "▾" : "▸"}</span>}{f.cell(r)}</Td>)}
                </tr>
                {isOpen && under(r).map((u, j) => (
                  <tr key={`${id}|${rowKey(u, j)}`} className="bg-surface-2/30">
                    {figures.map((f, n) => <Td key={f.k} left={f.left} className={cn(f.tone?.(u), n === 0 && "pl-8 font-normal text-ink-secondary")}>{f.cell(u)}</Td>)}
                  </tr>
                ))}
              </Fragment>
            );
          })}
          {hasTotal && <tr className="font-semibold">{figures.map((f) => <Td key={f.k} left={f.left}>{f.total ?? ""}</Td>)}</tr>}
        </tbody>
      </table>
    </div>
  );
}

function PhoneRows<R>({ rows, figures, rowKey, onRow, rowAction, rowClass, sort, first, headless, under }: {
  rows: readonly R[]; figures: ReadonlyArray<Figure<R>>; rowKey: (row: R, index: number) => string;
  onRow: ((row: R) => void) | null; rowAction: string | null; rowClass?: (row: R) => string; sort: FigureSort | null; first: number; headless: boolean; under?: (row: R) => readonly R[];
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [limit, setLimit] = useState(first);
  const name = figures.find((f) => f.phone === "name");
  const ranked = sort?.state ? figures.find((f) => f.k === sort.state?.key && f.phone !== "name" && f.phone !== "off") : undefined;
  const main = ranked ?? figures.find((f) => f.phone === "main");
  const line = figures.filter((f) => f !== main && (f.phone === "line" || f.phone === "main"));
  const more = figures.filter((f) => f !== main && f.phone === "more");
  const value = (f: Figure<R>, r: R): ReactNode => (f.plain ? f.plain(r) : f.cell(r));
  const words = (f: Figure<R>, r: R): ReactNode => (f.say ? f.say(r) : <><span className="text-ink-muted">{f.label}</span> {value(f, r)}</>);
  const shown = rows.slice(0, limit);
  const left = rows.length - shown.length;
  const hasTotal = figures.some((f) => f.total !== undefined);
  const ranks = sort ? figures.filter((f) => f.phone !== "off" && f.sortable !== false) : [];

  return (
    <div>
      {sort && rows.length > 5 && (
        <div className="mb-1 flex items-center justify-end gap-1.5 text-[12px] text-ink-muted">
          <label className="flex items-center gap-1.5">Sort by
            <select className={cn(SELECT_CLS, "h-10")} value={sort.state?.key ?? ""} onChange={(e) => {
              if (e.target.value) sort.onSort(e.target.value);
              else if (sort.state) { sort.onSort(sort.state.key); if (sort.state.dir === "desc") sort.onSort(sort.state.key); }
            }}>
              <option value="">As listed</option>
              {ranks.map((f) => <option key={f.k} value={f.k}>{f.label}</option>)}
            </select>
          </label>
          {sort.state && (
            <button type="button" onClick={() => { const at = sort.state; if (!at) return; sort.onSort(at.key); if (at.dir === "asc") sort.onSort(at.key); }}
              aria-label={sort.state.dir === "desc" ? "Smallest first" : "Largest first"} title={sort.state.dir === "desc" ? "Smallest first" : "Largest first"}
              className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-border text-ink-secondary"><ArrowDownUp size={15} aria-hidden /></button>
          )}
        </div>
      )}
      {!headless && (name?.label || main?.label) && (
        <div className="flex justify-between gap-3 border-b border-border pb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-ink-muted">
          <span>{name?.label}</span><span className="text-right">{main?.label}</span>
        </div>
      )}
      <ul>
        {shown.map((r, i) => {
          const id = rowKey(r, i);
          const isOpen = open === id;
          const facts = line.map((f) => ({ f, text: words(f, r) })).filter((x) => x.text != null && x.text !== "");
          const unfolds = more.length > 0 || under != null;
          const act = unfolds ? () => setOpen(isOpen ? null : id) : onRow ? () => onRow(r) : null;
          const body = (
            <>
              <span className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 break-words text-[13.5px] font-semibold text-ink">{name && value(name, r)}</span>
                {main && <span className={cn("shrink-0 text-right text-[13.5px] font-semibold tabular-nums", main.tone?.(r) || "text-ink")}>{value(main, r)}</span>}
              </span>
              {facts.length > 0 && (
                <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] tabular-nums text-ink-secondary">
                  {facts.map(({ f, text }) => <span key={f.k} className={f.tone?.(r) ?? ""}>{text}</span>)}
                </span>
              )}
            </>
          );
          return (
            <li key={id} className={cn("border-b border-border", rowClass?.(r))}>
              {act ? (
                <button type="button" onClick={act} aria-expanded={unfolds ? isOpen : undefined} className="flex w-full items-center gap-2 py-2.5 text-left active:bg-surface-2/60">
                  <span className="min-w-0 flex-1">{body}</span>
                  {unfolds ? <ChevronDown size={16} aria-hidden className={cn("shrink-0 text-ink-muted transition-transform", isOpen && "rotate-180")} />
                    : <ChevronRight size={16} aria-hidden className="shrink-0 text-ink-muted" />}
                </button>
              ) : <div className="py-2.5">{body}</div>}
              {isOpen && (
                <div className="mb-2.5 rounded-md bg-surface-2/60 px-3 py-2.5">
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5">
                    {more.map((f) => (
                      <div key={f.k} className={cn("min-w-0", f.wide && "col-span-2")}>
                        <dt className="text-[11px] leading-snug text-ink-muted">{f.label}</dt>
                        <dd className={cn("break-words text-[13px] tabular-nums text-ink", f.tone?.(r))}>{f.cell(r)}</dd>
                      </div>
                    ))}
                  </dl>
                  {under && under(r).length > 0 && (
                    <ul className="mt-3 divide-y divide-border border-t border-border">
                      {under(r).map((u, j) => (
                        <li key={rowKey(u, j)} className="py-2">
                          <span className="flex items-baseline justify-between gap-3 text-[13px] text-ink"><span className="min-w-0 break-words">{name && value(name, u)}</span>{main && <span className="shrink-0 font-semibold tabular-nums">{value(main, u)}</span>}</span>
                          <span className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] tabular-nums text-ink-secondary">
                            {line.map((f) => ({ f, text: words(f, u) })).filter((x) => x.text != null && x.text !== "").map(({ f, text }) => <span key={f.k}>{text}</span>)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {onRow && rowAction && (
                    <button type="button" onClick={() => onRow(r)} className="mt-3 min-h-[40px] w-full rounded-md border border-primary/40 bg-surface px-3 text-[13px] font-semibold text-primary active:bg-primary-soft">{rowAction}</button>
                  )}
                </div>
              )}
            </li>
          );
        })}
        {hasTotal && (
          <li className="py-2.5 font-semibold">
            <span className="flex items-baseline justify-between gap-3 text-[13.5px] text-ink"><span>{name?.total ?? "Total"}{left > 0 ? ` of all ${rows.length}` : ""}</span><span className="tabular-nums">{main?.total}</span></span>
            <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] font-normal tabular-nums text-ink-secondary">
              {line.filter((f) => f.total !== undefined && f.total !== "").map((f) => <span key={f.k}><span className="text-ink-muted">{f.label}</span> {f.total}</span>)}
            </span>
          </li>
        )}
      </ul>
      {left > 0 && (
        <button type="button" onClick={() => setLimit((n) => n + NEXT)} className="mt-1 min-h-[44px] w-full rounded-md text-[13px] font-semibold text-primary active:bg-surface-2">
          {left <= NEXT ? `Show all ${rows.length}` : `Show ${NEXT} more of ${rows.length}`}
        </button>
      )}
    </div>
  );
}
