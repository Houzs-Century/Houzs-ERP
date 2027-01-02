const REPLY_CAP = 1000;

/** The table behind a reply that filled the 1,000-row cap on a request that never asked for a page of that size, or null. */
export function cappedTable(url: string, contentRange: string | null): string | null {
  const range = /^(\d+)-(\d+)\//.exec(contentRange ?? "");
  if (!range || Number(range[2]) - Number(range[1]) + 1 < REPLY_CAP) return null;
  const { pathname, searchParams } = new URL(url);
  const limit = searchParams.get("limit");
  if (limit !== null && Number(limit) <= REPLY_CAP) return null;
  return pathname.replace(/^.*\/rest\/v1\//, "");
}

export function warnWhenCapped(url: string, contentRange: string | null): void {
  const table = cappedTable(url, contentRange);
  // eslint-disable-next-line no-console -- the only sign that a read lost rows: the database answers 200
  if (table) console.warn(`[row-cap] ${table}: the answer stopped at ${REPLY_CAP} rows and was not paged, so rows may be missing`);
}
