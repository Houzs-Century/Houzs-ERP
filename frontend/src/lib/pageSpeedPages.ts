import { routePatternMatches, STAFF_ROUTE_PATTERNS } from "../routing/routeManifest";
import type { PageSpeedParts, PageSpeedRow } from "./pageSpeed";
import type { RequestTimes } from "./requestTimes";

const STAFF_PAGE_ON_PHONE = "phone:staff-page";
const paramCount = (pattern: string): number => pattern.split("/:").length - 1;
const EXACT_FIRST = [...STAFF_ROUTE_PATTERNS].sort((a, b) => paramCount(a) - paramCount(b));

/** The pattern of a staff page, or null for a path the app does not list. */
export function staffPagePattern(path: string): string | null {
  return EXACT_FIRST.find((pattern) => routePatternMatches(pattern, path)) ?? null;
}

function patternName(page: string): string | null {
  if (page.startsWith("/")) return staffPagePattern(page);
  if (!page.startsWith(`${STAFF_PAGE_ON_PHONE}/`)) return page;
  const pattern = staffPagePattern(page.slice(STAFF_PAGE_ON_PHONE.length));
  return pattern && `${STAFF_PAGE_ON_PHONE}${pattern}`;
}

const addParts = (a: PageSpeedParts, b: PageSpeedParts): PageSpeedParts => ({
  server_ms: a.server_ms + b.server_ms,
  network_ms: a.network_ms + b.network_ms,
  code_ms: a.code_ms + b.code_ms,
  slow_ms: a.slow_ms + b.slow_ms,
  slow_server_ms: a.slow_server_ms + b.slow_server_ms,
  slow_network_ms: a.slow_network_ms + b.slow_network_ms,
  slow_code_ms: a.slow_code_ms + b.slow_code_ms,
});

/** What may leave the browser: paths become their patterns, unlisted ones are dropped. */
export function toPatternRows(rows: PageSpeedRow[]): PageSpeedRow[] {
  const out = new Map<string, PageSpeedRow>();
  for (const row of rows) {
    const page = patternName(row.page);
    if (!page) continue;
    const key = `${row.device} ${page}`;
    const sum = out.get(key);
    if (!sum) {
      out.set(key, { ...row, page });
      continue;
    }
    sum.n += row.n;
    sum.total_ms += row.total_ms;
    sum.worst_ms = Math.max(sum.worst_ms, row.worst_ms);
    sum.slow_n += row.slow_n;
    sum.stuck_n += row.stuck_n;
    sum.parts = addParts(sum.parts, row.parts);
  }
  return [...out.values()];
}

/** The requests behind the pages, under the same names; a request of an unlisted page is only counted. */
export function toPatternRequests(requests: RequestTimes): RequestTimes {
  const slow = requests.slow.flatMap((row) => {
    const page = patternName(row.page);
    return page ? [{ ...row, page }] : [];
  });
  return { ...requests, slow };
}
