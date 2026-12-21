/**
 * Says out loud which column funnels / search are narrowing a table.
 *
 * Owner 2026-11-10: Delivery Planning's Overdue tab (badge 37) drew 0 rows and
 * "No orders need delivering in this view." The API had returned all 37; a
 * Delivery Date funnel remembered from earlier in the visit hid every one, and
 * the only trace of it was a 10px icon in the header. A screen that shows
 * "nothing" while it is hiding rows is wrong information, so the empty state
 * names the filters and the toolbar carries a chip while any funnel is set.
 */
import { FilterX, X } from "lucide-react";
import { headerLabel } from "../lib/columnHeaderLabel";
import { fmtDate } from "../../../shared/src/vendor/shared/format";
import { isConditionToken, parseCondition, DATE_PRESETS } from "./dataTableConditionFilters";
import { docRangeLabel } from "./columnFilterLogic";

export type ActiveFilter = { key: string; label: string; detail: string };

function describeToken(token: string): string {
  const c = parseCondition(token);
  if (!c) return token;
  if (c.kind === "preset") return DATE_PRESETS.find((p) => p.key === c.preset)?.label ?? c.preset;
  if (c.kind === "dateRange") {
    const from = c.from ? fmtDate(c.from) : null;
    const to = c.to ? fmtDate(c.to) : null;
    if (from && to) return from === to ? from : `${from} – ${to}`;
    return from ? `from ${from}` : to ? `until ${to}` : "any date";
  }
  if (c.kind === "docFind" || c.kind === "textContains") return `contains "${c.q}"`;
  if (c.kind === "docRange") return docRangeLabel(c.from, c.to);
  if (c.min != null && c.max != null) return `${c.min} – ${c.max}`;
  return c.min != null ? `at least ${c.min}` : c.max != null ? `at most ${c.max}` : "any number";
}

/** One funnel's allow-list in a few words: conditions spelled out, ticked
 *  values listed up to two, then counted. */
export function describeFilterValues(values: readonly string[]): string {
  const conditions = values.filter(isConditionToken).map(describeToken);
  const plain = values.filter((v) => !isConditionToken(v)).map((v) => (v === "—" ? "(blank)" : v));
  const ticked = plain.length === 0 ? [] : plain.length <= 2 ? [plain.join(", ")] : [`${plain.length} values`];
  return [...conditions, ...ticked].join("; ");
}

/** The funnels that are set, named by their header label, in column order.
 *  A remembered key whose column no longer exists filters nothing, so it is
 *  left out rather than reported. */
export function activeFilterSummary(
  colFilters: Readonly<Partial<Record<string, readonly string[]>>>,
  columns: readonly { key: string; label: string }[],
): ActiveFilter[] {
  return columns
    .filter((c) => (colFilters[c.key]?.length ?? 0) > 0)
    .map((c) => ({ key: c.key, label: headerLabel(c.label), detail: describeFilterValues(colFilters[c.key] ?? []) }));
}

/** The empty-state text when rows exist but the funnels / search hide them all. */
export function FilteredEmptyNotice({
  hiddenCount,
  filters,
  query,
  onClear,
}: {
  hiddenCount: number;
  filters: readonly ActiveFilter[];
  query: string | null;
  onClear: () => void;
}) {
  const parts = [
    ...filters.map((f) => `${f.label} (${f.detail})`),
    ...(query ? [`search "${query}"`] : []),
  ];
  return (
    <span data-testid="filtered-empty" className="inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
      <span className="text-ink-secondary">
        {hiddenCount.toLocaleString()} {hiddenCount === 1 ? "row" : "rows"} hidden by your filters: {parts.join(", ")}.
      </span>
      <button type="button" onClick={onClear} className="font-medium text-primary underline underline-offset-2 hover:text-accent">
        Clear filters
      </button>
    </span>
  );
}

/** One removable chip per column funnel that is set, plus Clear all (owner design 2026-12-10). */
export function ActiveFiltersChip({ filters, onClear, onRemove }: {
  filters: readonly ActiveFilter[];
  onClear: () => void;
  onRemove: (key: string) => void;
}) {
  if (filters.length === 0) return null;
  return (
    <span role="status" data-testid="active-filters-chip" className="inline-flex max-w-full flex-wrap items-center gap-1.5">
      {filters.map((f) => (
        <button
          key={f.key}
          type="button"
          onClick={() => onRemove(f.key)}
          title={`Remove the ${f.label} filter`}
          aria-label={`Remove filter ${f.label}: ${f.detail}`}
          className="inline-flex h-7 max-w-[320px] items-center gap-1 rounded-full bg-primary/10 pl-3 pr-2 text-[12px] font-semibold text-primary hover:bg-primary/15"
        >
          <span className="truncate">{f.label}: {f.detail}</span>
          <X size={12} aria-hidden className="shrink-0" />
        </button>
      ))}
      <button type="button" onClick={onClear} className="inline-flex h-7 items-center gap-0.5 px-1.5 text-[12px] font-semibold text-primary underline-offset-2 hover:underline">
        <FilterX size={12} aria-hidden />
        Clear all
      </button>
    </span>
  );
}
