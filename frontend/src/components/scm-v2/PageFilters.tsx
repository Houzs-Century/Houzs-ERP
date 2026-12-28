import { useState } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { cn } from "../../lib/utils";
import { useSmallViewport } from "../../hooks/useSmallViewport";
import { ResizableDrawer } from "../ResizableDrawer";
import { SELECT_CLS } from "./OverviewKit";

export interface PageFilter {
  label: string;
  all: string;
  value: string;
  options: ReadonlyArray<readonly [string, string]>;
  onChange: (value: string) => void;
}

const Choice = ({ f, className }: { f: PageFilter; className: string }) => (
  <select aria-label={f.label} value={f.value} onChange={(e) => f.onChange(e.target.value)} className={cn(className, f.value && "border-primary/60 font-semibold")}>
    <option value="">{f.all}</option>
    {f.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
  </select>
);

export function PageFilters({ filters, onClear }: { filters: readonly PageFilter[]; onClear: () => void }) {
  const small = useSmallViewport();
  const [open, setOpen] = useState(false);
  const on = filters.filter((f) => f.value);
  if (!small) return (
    <>
      {filters.map((f) => <Choice key={f.label} f={f} className={SELECT_CLS} />)}
      {on.length > 0 && <button type="button" onClick={onClear} className="text-[12px] font-semibold text-primary hover:underline">Clear filters</button>}
    </>
  );
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={cn("inline-flex min-h-[40px] items-center gap-1.5 rounded-md border bg-surface px-3 text-[12.5px] font-semibold", on.length ? "border-primary/60 text-primary" : "border-border text-ink-secondary")}>
        <SlidersHorizontal size={15} aria-hidden />Filter{on.length > 0 && ` (${on.length})`}
      </button>
      {on.map((f) => (
        <button key={f.label} type="button" onClick={() => f.onChange("")} aria-label={`Remove filter: ${f.label}`} className="inline-flex min-h-[40px] max-w-full items-center gap-1.5 rounded-full bg-primary-soft px-3 text-[12.5px] text-primary-ink">
          <span className="truncate">{f.options.find(([v]) => v === f.value)?.[1] ?? f.value}</span><X size={14} aria-hidden className="shrink-0" />
        </button>
      ))}
      {open && (
        <ResizableDrawer onClose={() => setOpen(false)} title="Filter" storageKey="overview-filter-width" defaultWidth={420} ariaLabel="Filter">
          <div className="space-y-4 p-4">
            {filters.map((f) => (
              <label key={f.label} className="block text-[13px] font-semibold text-ink">{f.label}
                <Choice f={f} className="mt-1 block min-h-[44px] w-full rounded-md border border-border bg-surface px-3 text-[14px] font-normal text-ink" />
              </label>
            ))}
            <div className="flex gap-2 pt-2">
              <button type="button" onClick={onClear} disabled={on.length === 0} className="min-h-[44px] flex-1 rounded-md border border-border text-[14px] font-semibold text-ink-secondary disabled:opacity-50">Clear all</button>
              <button type="button" onClick={() => setOpen(false)} className="min-h-[44px] flex-1 rounded-md bg-primary text-[14px] font-semibold text-white">Show results</button>
            </div>
          </div>
        </ResizableDrawer>
      )}
    </>
  );
}
