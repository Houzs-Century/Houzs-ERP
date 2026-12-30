import { useCallback, useRef, useState } from "react";

/**
 * Server-side sort state for paginated list pages.
 *
 * Pair with `<DataTable serverSort onSortChange={handleSortChange} />`
 * so the table reports header-click sort changes back to the page,
 * which then includes `sort_by` / `sort_dir` in its query and re-fetches
 * page 1.
 *
 * Spread `sortParams` into `buildQuery({...})` so unset values (no
 * column sorted) drop out cleanly.
 *
 * Optional `onChange` callback fires whenever sort changes — pages
 * use it to reset pagination back to page 1 (otherwise you'd land on
 * page 5 of a freshly-sorted result, which is rarely what you want).
 *
 * The DataTable remembers the sort and reports it once when it is first
 * drawn. A page showing the table waits for `sortKnown` before it asks for
 * the list; without it the list is asked for twice, unsorted then sorted.
 * That first report is not a change: it leaves the page number in the
 * address alone.
 */
export type SortDir = "asc" | "desc";
export interface SortState {
  key: string;
  dir: SortDir;
}

export function useServerSort(onChange?: () => void) {
  const [sort, setSort] = useState<SortState | null>(null);
  const [sortKnown, setSortKnown] = useState(false);
  const last = useRef<string | null | undefined>(undefined);

  const handleSortChange = useCallback(
    (next: SortState | null) => {
      const reported = next ? `${next.key}:${next.dir}` : null;
      const changed = last.current !== undefined && last.current !== reported;
      last.current = reported;
      setSort(next);
      setSortKnown(true);
      if (changed) onChange?.();
    },
    [onChange]
  );

  return {
    sort,
    sortKnown,
    sortParams: {
      sort_by: sort?.key,
      sort_dir: sort?.dir,
    } as { sort_by?: string; sort_dir?: SortDir },
    handleSortChange,
  };
}
