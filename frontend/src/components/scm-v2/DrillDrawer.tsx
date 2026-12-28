// The second layer of every Overview (owner, 2026-10-18: "click a figure and
// dig into the data behind it"): a figure opens this slide-over with the rows
// that make it up — searchable, totalled, each row opening its document.
import { useMemo, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { ResizableDrawer } from "../ResizableDrawer";
import { Th, Td } from "./OverviewKit";
import { cn } from "../../lib/utils";
import { useSmallViewport } from "../../hooks/useSmallViewport";

/** Where a column goes on a phone: the row's name, its one figure on the right, the small line under it, or nowhere. */
export type DrillPlace = "name" | "main" | "line" | "off";

export interface DrillColumn<R> {
  label: string;
  left: boolean;
  render: (row: R) => ReactNode;
  text: ((row: R) => string) | null;
  sum: ((row: R) => number) | null;
  format: ((n: number) => string) | null;
  phone: DrillPlace;
}

export interface Drill<R> {
  title: string;
  subtitle: string;
  rows: R[];
  columns: Array<DrillColumn<R>>;
  rowKey: (row: R) => string;
  onRow: ((row: R) => void) | null;
  groupBy: ((row: R) => string) | null;
}

/** Rows under their heading, headings in order. */
export function drillGroups<R>(rows: readonly R[], groupBy: ((row: R) => string) | null): Array<{ key: string | null; rows: R[] }> {
  if (!groupBy) return [{ key: null, rows: [...rows] }];
  const by = new Map<string, R[]>();
  for (const r of rows) { const k = groupBy(r); by.set(k, [...(by.get(k) ?? []), r]); }
  return [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, list]) => ({ key, rows: list }));
}

/** Show `drill` when set; `onClose` clears it. */
export function DrillDrawer<R>({ drill, onClose }: { drill: Drill<R> | null; onClose: () => void }) {
  const small = useSmallViewport();
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    if (!drill) return [];
    const s = q.trim().toLowerCase();
    if (!s) return drill.rows;
    return drill.rows.filter((r) => drill.columns.some((c) => c.text?.(r).toLowerCase().includes(s)));
  }, [drill, q]);
  if (!drill) return null;
  const sums = drill.columns.map((c) => (c.sum ? shown.reduce((a, r) => a + (c.sum as (row: R) => number)(r), 0) : null));
  return (
    <ResizableDrawer onClose={() => { setQ(""); onClose(); }} title={drill.title} subtitle={`${drill.subtitle} · ${shown.length} of ${drill.rows.length}`}
      storageKey="overview-drill-width" defaultWidth={760} ariaLabel={drill.title}>
      <div className="p-3">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search these rows" aria-label="Search these rows" autoFocus={!small}
          className="mb-2 h-11 w-full rounded-md border border-border bg-surface px-2 text-[12.5px] sm:h-8" />
        {drill.rows.length === 0 ? <p className="py-6 text-center text-[12.5px] text-ink-muted">Nothing behind this figure.</p> : small ? <PhoneRows drill={drill} shown={shown} /> : (
          <table className="w-full border-collapse">
            <thead className="sticky top-0 bg-surface"><tr>{drill.columns.map((c) => <Th key={c.label} left={c.left}>{c.label}</Th>)}</tr></thead>
            <tbody>
              {drillGroups(shown, drill.groupBy).map((g) => [
                g.key != null && (
                  <tr key={`g-${g.key}`} className="bg-surface-2">
                    <td colSpan={drill.columns.length} className="border-b border-border px-2.5 py-1.5 text-[12px] font-semibold text-ink">{g.key} · {g.rows.length}</td>
                  </tr>
                ),
                ...g.rows.map((r) => (
                  <tr key={drill.rowKey(r)} onClick={drill.onRow ? () => (drill.onRow as (row: R) => void)(r) : undefined}
                    className={cn(drill.onRow && "cursor-pointer hover:bg-surface-2/60")}>
                    {drill.columns.map((c) => <Td key={c.label} left={c.left} className={c.left ? "max-w-[260px] truncate" : ""}>{c.render(r)}</Td>)}
                  </tr>
                )),
              ])}
              {sums.some((x) => x != null) && (
                <tr className="font-semibold">
                  {drill.columns.map((c, i) => <Td key={c.label} left={c.left}>{i === 0 ? "Total" : sums[i] != null ? (c.format ? c.format(sums[i] as number) : (sums[i] as number).toLocaleString()) : ""}</Td>)}
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </ResizableDrawer>
  );
}

const PAGE = 60;

function PhoneRows<R>({ drill, shown }: { drill: Drill<R>; shown: readonly R[] }) {
  const [limit, setLimit] = useState(PAGE);
  const name = drill.columns.find((c) => c.phone === "name");
  const main = drill.columns.find((c) => c.phone === "main");
  const line = drill.columns.filter((c) => c.phone === "line");
  const fact = (c: DrillColumn<R>, r: R): ReactNode => {
    if (c.text?.(r) === "") return null;
    const v = c.render(r);
    if (v == null || v === "—" || v === "") return null;
    return c.left ? v : <><span className="text-ink-muted">{c.label}</span> {v}</>;
  };
  if (shown.length === 0) return <p className="py-6 text-center text-[12.5px] text-ink-muted">No row fits this search.</p>;
  return (
    <div>
      {main?.sum && (
        <p className="flex justify-between border-b border-border pb-2 text-[13px] font-semibold text-ink">
          <span>Total of {shown.length}</span><span className="tabular-nums">{(main.format ?? String)(shown.reduce((a, r) => a + (main.sum as (row: R) => number)(r), 0))}</span>
        </p>
      )}
      {drillGroups(shown.slice(0, limit), drill.groupBy).map((g) => (
        <section key={g.key ?? "all"}>
          {g.key != null && <h3 className="bg-surface-2 px-2 py-1.5 text-[12.5px] font-semibold text-ink">{g.key} · {shown.filter((r) => drill.groupBy?.(r) === g.key).length}</h3>}
          <ul>
            {g.rows.map((r) => {
              const facts = line.map((c) => ({ c, v: fact(c, r) })).filter((x) => x.v != null);
              const body = (
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-3 text-[13.5px] font-semibold text-ink">
                    <span className="min-w-0 break-words">{name?.render(r)}</span>
                    {main && <span className="shrink-0 tabular-nums">{main.render(r)}</span>}
                  </span>
                  <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] tabular-nums text-ink-secondary">
                    {facts.map(({ c, v }) => <span key={c.label} className="line-clamp-2 min-w-0">{v}</span>)}
                  </span>
                </span>
              );
              return (
                <li key={drill.rowKey(r)} className="border-b border-border">
                  {drill.onRow ? (
                    <button type="button" onClick={() => drill.onRow?.(r)} className="flex w-full items-center gap-2 py-2.5 text-left active:bg-surface-2/60">{body}<ChevronRight size={16} aria-hidden className="shrink-0 text-ink-muted" /></button>
                  ) : <div className="flex py-2.5">{body}</div>}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {shown.length > limit && (
        <button type="button" onClick={() => setLimit((n) => n + PAGE)} className="mt-1 min-h-[44px] w-full rounded-md text-[13px] font-semibold text-primary active:bg-surface-2">Show more · {limit} of {shown.length} shown</button>
      )}
    </div>
  );
}

/** A column: label, left-aligned, how a cell reads, what search sees (empty = left out of a phone row), what sums, its place on a phone. */
export function col<R>(label: string, left: boolean, render: (row: R) => ReactNode, text: ((row: R) => string) | null, sum: ((row: R) => number) | null, format: ((n: number) => string) | null, phone: DrillPlace): DrillColumn<R> {
  return { label, left, render, text, sum, format, phone };
}
