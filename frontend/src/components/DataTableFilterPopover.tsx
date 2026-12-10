import { useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "../lib/utils";
import { DateField } from "../vendor/scm/components/DateField";
import { DATE_PRESETS, conditionToken, isConditionToken, parseCondition, type Condition } from "./dataTableConditionFilters";
import { docRange, parseBound, type DocParts } from "./columnFilterLogic";

export type FilterKind = "date" | "number" | "doc" | "text";

/** The width and height of the funnel popover: about 380 px on a desktop, a
 *  normal anchored popover of at most 340 px on a phone (owner 2026-12-10). */
export function filterPopoverSize(viewport: { width: number; height: number }): { width: number; maxHeight: number } {
  const phone = viewport.width < 640;
  return {
    width: Math.max(220, Math.min(phone ? 340 : 380, viewport.width - 24)),
    maxHeight: Math.max(240, phone ? Math.min(520, viewport.height - 160) : Math.min(640, viewport.height - 16)),
  };
}

type DocMode = "find" | "range" | "list";

const SEC = "text-[11px] font-bold uppercase tracking-wide text-ink-muted";
const INPUT = "h-9 w-full min-w-0 rounded-md border border-border bg-bg px-2.5 text-[13px] outline-none focus:border-primary";
const SMALL_BTN = "inline-flex h-7 items-center rounded-md border px-2 text-[12px] transition-colors disabled:cursor-not-allowed disabled:opacity-40";
const PILL = "h-8 truncate rounded-md border px-1 text-[12px] transition-colors";

function initialDocMode(current: Condition | null, ticked: number): DocMode {
  if (current?.kind === "docRange") return "range";
  if (current?.kind === "docFind") return "find";
  return ticked > 0 ? "list" : "find";
}

/** The funnel popover of one column: sort and freeze on one line at the top,
 *  the condition for the column's kind, the value list, and Clear | Cancel | Apply. */
export function DataTableFilterPopover({
  label, kind, style, tokens, values, filterLabel, docBase, newestFirst, canSort, sortActive, anyFrozen,
  query, onQuery, onSort, onFreezeUpTo, onUnfreezeAll, onSetFilter, onToggleValue, onClose,
}: {
  label: string;
  kind: FilterKind;
  style: CSSProperties;
  tokens: readonly string[];
  values: ReadonlyArray<readonly [string, number]>;
  filterLabel: ((value: string) => string) | null;
  docBase: DocParts;
  newestFirst: boolean;
  canSort: boolean;
  sortActive: "asc" | "desc" | null;
  anyFrozen: boolean;
  query: string;
  onQuery: (q: string) => void;
  onSort: (dir: "asc" | "desc") => void;
  onFreezeUpTo: () => void;
  onUnfreezeAll: () => void;
  onSetFilter: (tokens: string[]) => void;
  onToggleValue: (value: string) => void;
  onClose: () => void;
}) {
  const [opened] = useState(() => [...tokens]);
  const conditionTokens = tokens.filter(isConditionToken);
  const current = conditionTokens.length > 0 ? parseCondition(conditionTokens[0]!) : null;
  const selected = new Set(tokens.filter((v) => !isConditionToken(v)));
  const [mode, setMode] = useState<DocMode>(() => initialDocMode(current, selected.size));
  const [from, setFrom] = useState(current?.kind === "dateRange" ? current.from ?? "" : current?.kind === "docRange" ? current.from : "");
  const [to, setTo] = useState(current?.kind === "dateRange" ? current.to ?? "" : current?.kind === "docRange" ? current.to : "");
  const [min, setMin] = useState(current?.kind === "numRange" && current.min != null ? String(current.min) : "");
  const [max, setMax] = useState(current?.kind === "numRange" && current.max != null ? String(current.max) : "");
  const [text, setText] = useState(current?.kind === "docFind" || current?.kind === "textContains" ? current.q : "");

  const [docFrom, docTo] = kind === "doc" && mode === "range" ? docRange(from, to, docBase) : ["", ""];
  const preset = current?.kind === "preset" ? current.preset : null;
  const ticked = [...selected];

  const typed = (): Condition | null => {
    if (kind === "date") return from || to ? { kind: "dateRange", from: from || null, to: to || null } : null;
    if (kind === "number") {
      const lo = parseBound(min);
      const hi = parseBound(max);
      return lo == null && hi == null ? null : { kind: "numRange", min: lo, max: hi };
    }
    if (kind === "doc") {
      if (mode === "find") return text.trim() ? { kind: "docFind", q: text.trim() } : null;
      if (mode === "range") return docFrom || docTo ? { kind: "docRange", from: docFrom, to: docTo } : null;
      return null;
    }
    return text.trim() ? { kind: "textContains", q: text.trim() } : null;
  };

  const apply = () => {
    const c = typed();
    if (kind === "doc") {
      onSetFilter(mode === "list" ? ticked : c ? [conditionToken(c)] : []);
    } else if (c) {
      onSetFilter([conditionToken(c), ...ticked]);
    } else if (kind === "date" && current?.kind === "preset") {
      onSetFilter([...conditionTokens, ...ticked]);
    } else {
      onSetFilter(ticked);
    }
    onClose();
  };
  const clear = () => {
    setFrom(""); setTo(""); setMin(""); setMax(""); setText("");
    onSetFilter([]);
  };
  const cancel = () => {
    onSetFilter(opened);
    onClose();
  };
  const onEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); apply(); }
  };

  const q = query.trim().toLowerCase();
  const shown = q ? values.filter(([v]) => (filterLabel?.(v) ?? v).toLowerCase().includes(q)) : values;
  const shownValues = shown.map(([v]) => v);
  const showList = kind !== "doc" || mode === "list";
  const selectAll = () => onSetFilter([...conditionTokens, ...new Set([...selected, ...shownValues])]);
  const invert = () => {
    const shownSet = new Set(shownValues);
    onSetFilter([...conditionTokens, ...ticked.filter((v) => !shownSet.has(v)), ...shownValues.filter((v) => !selected.has(v))]);
  };

  let middle: ReactNode = null;
  if (kind === "date") {
    middle = (
      <>
        <span className={SEC}>Quick range</span>
        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
          {DATE_PRESETS.map((p) => (
            <button
              key={p.key}
              type="button"
              aria-pressed={preset === p.key}
              onClick={() => { setFrom(""); setTo(""); onSetFilter([...(preset === p.key ? [] : [conditionToken({ kind: "preset", preset: p.key })]), ...ticked]); }}
              className={cn(PILL, preset === p.key ? "border-primary bg-primary/10 font-semibold text-primary" : "border-border text-ink hover:border-primary/40")}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex min-w-0 flex-col gap-1 text-[12px] text-ink-muted">
            From
            <DateField aria-label="From date" value={from} onChange={setFrom} fullWidth className="min-w-0" />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-[12px] text-ink-muted">
            To
            <DateField aria-label="To date" value={to} onChange={setTo} fullWidth className="min-w-0" />
          </label>
        </div>
      </>
    );
  } else if (kind === "number") {
    middle = (
      <>
        <span className={SEC}>Between</span>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex min-w-0 flex-col gap-1 text-[12px] text-ink-muted">
            Min
            <input aria-label="Minimum" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} onKeyDown={onEnter} className={INPUT} />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-[12px] text-ink-muted">
            Max
            <input aria-label="Maximum" inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} onKeyDown={onEnter} className={INPUT} />
          </label>
        </div>
      </>
    );
  } else if (kind === "doc") {
    middle = (
      <>
        <div className="flex overflow-hidden rounded-md border border-border" role="group" aria-label="How to filter numbers">
          {([["find", "Find"], ["range", "Range"], ["list", "Pick from list"]] as const).map(([m, l], i) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className={cn("h-8 flex-1 text-[12.5px]", i > 0 && "border-l border-border", mode === m ? "bg-primary font-semibold text-white" : "bg-surface text-ink")}
            >
              {l}
            </button>
          ))}
        </div>
        {mode === "find" && (
          <>
            <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
              Find
              <input autoFocus aria-label={`Find in ${label}`} placeholder="2612-005, 13255 ..." value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onEnter} className={INPUT} />
            </label>
            <span className="text-[11.5px] text-ink-muted">Matches any part of the number; spaces, dashes and capitals do not matter.</span>
          </>
        )}
        {mode === "range" && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex min-w-0 flex-col gap-1 text-[12px] text-ink-muted">
                From
                <input autoFocus aria-label={`${label} from`} placeholder="2612-001" value={from} onChange={(e) => setFrom(e.target.value)} onKeyDown={onEnter} className={INPUT} />
                {docFrom && <span className="truncate font-mono text-[11px] text-ink-secondary" data-testid="doc-from-resolved">= {docFrom}</span>}
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-[12px] text-ink-muted">
                To
                <input aria-label={`${label} to`} placeholder="030" value={to} onChange={(e) => setTo(e.target.value)} onKeyDown={onEnter} className={INPUT} />
                {docTo && <span className="truncate font-mono text-[11px] text-ink-secondary" data-testid="doc-to-resolved">= {docTo}</span>}
              </label>
            </div>
            <span className="text-[11.5px] text-ink-muted">
              Type only the part you need: &quot;2612-001&quot; to &quot;030&quot;, or &quot;2611&quot; to &quot;2612&quot; for whole months.
              {docBase.pre ? ` The ${docBase.pre} part is filled in for you;` : ""} type &quot;DO&quot; or &quot;2990-SO&quot; first for another document.
            </span>
          </>
        )}
      </>
    );
  } else {
    middle = (
      <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
        Contains
        <input aria-label={`${label} contains`} placeholder="Type part of a value" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onEnter} className={INPUT} />
      </label>
    );
  }

  return (
    <div
      className="fixed z-[120] flex flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-slab"
      style={style}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      data-testid="column-filter-popover"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-3 py-2">
        <span className="min-w-0 truncate text-[10.5px] font-bold uppercase tracking-brand text-ink-secondary">{label}</span>
        <span className="flex shrink-0 gap-1">
          {(["asc", "desc"] as const).map((dir) => (
            <button
              key={dir}
              type="button"
              disabled={!canSort}
              aria-label={newestFirst ? (dir === "asc" ? "Sort Oldest → Newest" : "Sort Newest → Oldest") : dir === "asc" ? "Sort A → Z" : "Sort Z → A"}
              onClick={() => { onSort(dir); onClose(); }}
              className={cn(SMALL_BTN, sortActive === dir ? "border-primary bg-primary/10 font-semibold text-primary" : "border-border text-ink hover:border-primary/40")}
            >
              {newestFirst ? (dir === "asc" ? "Oldest" : "Newest") : dir === "asc" ? "A→Z" : "Z→A"}
            </button>
          ))}
          <button type="button" aria-label="Freeze up to here" title="Freeze columns up to here" onClick={() => { onFreezeUpTo(); onClose(); }} className={cn(SMALL_BTN, "border-border text-ink hover:border-primary/40")}>
            Freeze
          </button>
          {anyFrozen && (
            <button type="button" aria-label="Unfreeze all" onClick={() => { onUnfreezeAll(); onClose(); }} className={cn(SMALL_BTN, "border-border text-ink hover:border-primary/40")}>
              Unfreeze
            </button>
          )}
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain px-3 py-3">
        {middle}
        {showList && (
          <>
            <span className={SEC}>{kind === "doc" ? "Values" : "Or pick values"}</span>
            <input
              autoFocus={kind === "date" || kind === "number"}
              value={query}
              onChange={(e) => onQuery(e.target.value)}
              placeholder="Search values…"
              className={INPUT}
            />
            <div className="flex items-center justify-between text-[12px]">
              <span className="flex gap-2.5 font-semibold">
                <button type="button" onClick={selectAll} disabled={shownValues.length === 0} className="text-primary disabled:text-ink-muted/50">Select all</button>
                <button type="button" onClick={invert} disabled={shownValues.length === 0} className="text-primary disabled:text-ink-muted/50">Invert</button>
              </span>
              <span className="text-ink-muted">{selected.size} picked</span>
            </div>
            <div className="max-h-[220px] shrink-0 overflow-y-auto overscroll-contain rounded-md border border-border-subtle py-1">
              {shown.length === 0 && <div className="px-3 py-2 text-[12px] text-ink-muted">No values</div>}
              {shown.map(([v, n]) => (
                <label key={v} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[12.5px] text-ink hover:bg-surface-dim">
                  <input type="checkbox" checked={selected.has(v)} onChange={() => onToggleValue(v)} className="accent-accent" />
                  <span className="min-w-0 flex-1 truncate" title={v}>{filterLabel?.(v) ?? v}</span>
                  <span className="shrink-0 font-mono text-[10px] text-ink-muted">{n}</span>
                </label>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-subtle bg-surface-2 px-3 py-2">
        <button type="button" onClick={clear} disabled={tokens.length === 0 && !text && !from && !to && !min && !max} className="px-1 text-[13px] font-semibold text-primary disabled:text-ink-muted/50">
          Clear
        </button>
        <span className="flex gap-2">
          <button type="button" onClick={cancel} className="h-8 px-2 text-[13px] font-semibold text-primary">Cancel</button>
          <button type="button" onClick={apply} className="h-8 rounded-md bg-primary px-4 text-[13px] font-semibold text-white">Apply</button>
        </span>
      </div>
    </div>
  );
}
