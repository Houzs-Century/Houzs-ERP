/** A paged list's cache key: the list's root, then every parameter its request
 *  sends, so a changed date window or column condition refetches instead of
 *  reusing the unfiltered page (2026-12-10: Sales Orders "This month" kept 4,082). */
export function pagedListKey(root: readonly string[], usp: URLSearchParams, ...extra: string[]): string[] {
  const sorted = new URLSearchParams([...usp.entries()].sort(([a], [b]) => a.localeCompare(b)));
  return [...root, sorted.toString(), ...extra];
}

/** The column conditions a paged list sends, one JSON object keyed by grid column. */
export function setColsParam(usp: URLSearchParams, cols: Record<string, string[]> | undefined): void {
  if (cols && Object.keys(cols).length > 0) usp.set('cols', JSON.stringify(cols));
}
