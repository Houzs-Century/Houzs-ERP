import { cn } from "../lib/utils";

/** Says that a search does not reach every record, and only when that is so:
 *  the list is loaded up to a limit and the limit is reached. */
export function SearchScopeHint({
  loadedCount,
  loadedLimit,
  className,
}: {
  loadedCount: number;
  loadedLimit: number | undefined;
  className?: string;
}) {
  if (!loadedLimit || loadedCount < loadedLimit) return null;
  return (
    <div className={cn("text-[11px] text-ink-muted", className)} data-search-scope>
      Search only covers the {loadedLimit.toLocaleString()} rows loaded here.
    </div>
  );
}
