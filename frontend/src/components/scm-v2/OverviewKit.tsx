import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Info } from "lucide-react";
import { cn } from "../../lib/utils";
import { useSmallViewport } from "../../hooks/useSmallViewport";

export const Th = ({ children, left }: { children: ReactNode; left?: boolean }) => (
  <th className={cn("border-b border-border px-2.5 py-2 align-bottom text-[10.5px] font-semibold uppercase leading-snug tracking-wider text-ink-muted", left ? "text-left" : "text-right")}>{children}</th>
);
/* Click a header to rank the rows by it, again to flip (owner 2026-10-23: "这些地方
   还是要可以 filter 和 sort 的" - which state has the highest rental rate). */
export type SortState = { key: string; dir: "asc" | "desc" } | null;
export function useTableSort<T>(rows: readonly T[], value: (row: T, key: string) => number | string | null) {
  const [sort, setSort] = useState<SortState>(null);
  const sorted = sort == null ? rows : [...rows].sort((a, b) => {
    const x = value(a, sort.key); const y = value(b, sort.key);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return sort.dir === "asc" ? c : -c;
  });
  const toggle = (key: string) => setSort((s) => (s?.key !== key ? { key, dir: "desc" } : s.dir === "desc" ? { key, dir: "asc" } : null));
  return { sorted, sort, toggle };
}
export const SortTh = ({ children, left, k, sort, onSort }: { children: ReactNode; left?: boolean; k: string; sort: SortState; onSort: (k: string) => void }) => (
  <th onClick={() => onSort(k)} aria-sort={sort?.key === k ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
    className={cn("cursor-pointer select-none border-b border-border px-2.5 py-2 align-bottom text-[10.5px] font-semibold uppercase leading-snug tracking-wider hover:text-primary", sort?.key === k ? "text-primary" : "text-ink-muted", left ? "text-left" : "text-right")}>
    {children}{sort?.key === k ? (sort.dir === "desc" ? " ▼" : " ▲") : ""}
  </th>
);
export const Td = ({ children, left, className }: { children: ReactNode; left?: boolean; className?: string }) => (
  <td className={cn("whitespace-nowrap border-b border-border px-2.5 py-1.5 text-[12.5px] tabular-nums", left ? "text-left" : "text-right", className)}>{children}</td>
);
/** What a figure means and how it is counted: behind the "i" beside a heading, one sentence each. */
export type Explained = readonly ReactNode[];
const HOW_LABEL = "How this is counted";
export function HowButton({ about, open, onToggle }: { about: string; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} aria-expanded={open} aria-label={`${HOW_LABEL}: ${about}`} title={HOW_LABEL}
      className={cn("-my-2.5 inline-flex h-11 w-9 shrink-0 items-center justify-center rounded-md sm:-my-1 sm:h-7 sm:w-7", open ? "text-primary" : "text-ink-muted hover:text-primary")}>
      <Info size={15} aria-hidden />
    </button>
  );
}
export function HowText({ how }: { how: Explained }) {
  return (
    <div className="border-b border-border bg-surface-2/50 px-4 py-2.5 text-[12.5px] leading-relaxed text-ink-secondary">
      {how.length === 1 ? <p>{how[0]}</p> : <ul className="list-disc space-y-1 pl-4">{how.map((line, i) => <li key={i}>{line}</li>)}</ul>}
    </div>
  );
}
const SHOW_PANEL = "overview:show-panel";
/** Bring a panel into view from elsewhere on the page; on a phone it unfolds too. */
export const showPanel = (id: string) => window.dispatchEvent(new CustomEvent(SHOW_PANEL, { detail: id }));

/** `note`: a short fact that stays in sight (a date, a total). `how`: explanations, one tap away; null when the title says it all.
 *  `phone`: "closed" folds the panel to its title and note on a phone, one tap from its content. A computer always shows it whole. */
export function Panel({ id, title, note, how, right, phone, children }: { id?: string; title: string; note?: ReactNode; how: Explained | null; right?: ReactNode; phone: "open" | "closed"; children: ReactNode }) {
  const small = useSmallViewport();
  const [explained, setExplained] = useState(false);
  const [unfolded, setUnfolded] = useState(phone === "open");
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!id) return;
    const show = (e: Event) => {
      if (!(e instanceof CustomEvent) || e.detail !== id) return;
      setUnfolded(true);
      requestAnimationFrame(() => box.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    };
    window.addEventListener(SHOW_PANEL, show);
    return () => window.removeEventListener(SHOW_PANEL, show);
  }, [id]);
  const folds = small && phone === "closed";
  const shown = !folds || unfolded;
  const heading = <h2 className="min-w-0 text-[14.5px] font-semibold leading-snug text-ink sm:text-[13.5px]">{title}</h2>;
  const info = how && <HowButton about={title} open={explained} onToggle={() => setExplained((x) => !x)} />;
  return (
    <section ref={box} id={id} className="min-w-0 scroll-mt-16 rounded-lg border border-border bg-surface">
      {folds ? (
        <header className={cn(shown && "border-b border-border")}>
          <button type="button" onClick={() => setUnfolded((x) => !x)} aria-expanded={shown} className="flex min-h-[52px] w-full items-center gap-2 px-3 py-2.5 text-left active:bg-surface-2/60">
            <span className="min-w-0 flex-1">{heading}{note && <span className="mt-0.5 block text-[12.5px] text-ink-secondary">{note}</span>}</span>
            <ChevronDown size={18} aria-hidden className={cn("shrink-0 text-ink-muted transition-transform", shown && "rotate-180")} />
          </button>
          {shown && (info || right) && <div className="flex flex-wrap items-center justify-end gap-2 px-3 pb-2">{right}{info}</div>}
        </header>
      ) : (
        <header className="flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-border px-3 py-2.5 sm:px-4">
          <span className="inline-flex min-w-0 items-center gap-0.5">{heading}{info}</span>
          {note && <span className="text-[12px] text-ink-secondary">{note}</span>}
          <span className="flex-1" />{right}
        </header>
      )}
      {shown && how && explained && <HowText how={how} />}
      {shown && <div className="overflow-x-auto p-3">{children}</div>}
    </section>
  );
}
export function Toggle<T extends string>({ value, options, onChange }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <span className="inline-flex overflow-hidden rounded-md border border-border text-[12px]">
      {options.map(([v, l]) => (
        <button key={v} type="button" onClick={() => onChange(v)} aria-pressed={value === v}
          className={cn("min-h-[38px] whitespace-nowrap px-3 py-1 sm:min-h-0 sm:px-2.5", value === v ? "bg-primary text-white" : "bg-surface text-ink-secondary hover:bg-surface-2")}>{l}</button>
      ))}
    </span>
  );
}
/** Pill tabs with a count, and a small red count of how many are already late
 *  (owner 2026-10-19: "show how many have started to go overdue"). */
export function StepTabs({ tabs, value, onChange }: { tabs: Array<[string, string, number, number]>; value: string; onChange: (k: string) => void }) {
  return (
    <div className="mb-2 flex flex-wrap gap-1.5">
      {tabs.map(([k, label, n, late]) => (
        <button key={k} type="button" onClick={() => onChange(k)}
          className={cn("relative min-h-[36px] rounded-full border px-3 py-1 text-[12px] sm:min-h-0", value === k ? "border-primary bg-primary text-white" : "border-border text-ink-secondary hover:bg-surface-2")}>
          {label} <span className="ml-1 tabular-nums opacity-80">{n}</span>
          {late > 0 && <span className="absolute -right-1.5 -top-1.5 min-w-[18px] rounded-full bg-err px-1 text-[10px] font-bold leading-[18px] text-white" title={`${late} late`}>{late}</span>}
        </button>
      ))}
    </div>
  );
}
export const SELECT_CLS = "min-h-[40px] max-w-full rounded-md border border-border bg-surface px-2 py-1 text-[12px] text-ink sm:min-h-0";
