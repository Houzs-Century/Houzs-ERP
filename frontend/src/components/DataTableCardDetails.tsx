import { ChevronRight } from "lucide-react";
import { cn } from "../lib/utils";
import type { Column, DataTableProps } from "./dataTableTypes";

/** A phone card's answer to the table's row arrow: the same child rows, stacked. */
export function DataTableCardDetails<T>({ row, expandable, columns, open, onToggle }: {
  row: T;
  expandable: NonNullable<DataTableProps<T>["expandable"]>;
  columns: Column<T>[];
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex min-h-[44px] w-full items-center justify-center gap-1.5 border-t border-border-subtle text-[13px] font-semibold text-primary"
      >
        <ChevronRight size={15} className={cn("transition-transform", open && "rotate-90")} aria-hidden />
        {open ? "Hide details" : "Show details"}
      </button>
      {open && (
        <div className="space-y-2 border-t border-border-subtle bg-surface-dim/30 p-2 [&_input[type=checkbox]]:h-5 [&_input[type=checkbox]]:w-5 [&_select]:min-h-[40px] [&_select]:w-full [&_select]:max-w-none">
          {expandable.childRows
            ? expandable.childRows(row).map((child) =>
                child.caption != null ? (
                  <div key={child.key} className={cn("overflow-x-auto text-[13px] text-ink", child.className)}>{child.caption}</div>
                ) : (
                  <div key={child.key} className={cn("rounded-md border border-border bg-surface p-2 text-[13px] text-ink", child.className)}>
                    {child.lead != null && <div className="mb-1 flex items-center">{child.lead}</div>}
                    <dl className="grid grid-cols-[6.5rem_1fr] items-center gap-x-2 gap-y-1">
                      {columns.filter((c) => child.cells[c.key] != null && child.cells[c.key] !== false && child.cells[c.key] !== "").map((c) => (
                        <div key={c.key} className="contents">
                          {c.label && <dt className="text-[11.5px] font-semibold text-ink-muted">{c.label}</dt>}
                          <dd className={cn("min-w-0 break-words", !c.label && "col-span-2")}>{child.cells[c.key]}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ),
              )
            : <div className="overflow-x-auto text-[13px] text-ink">{expandable.render?.(row)}</div>}
        </div>
      )}
    </div>
  );
}
