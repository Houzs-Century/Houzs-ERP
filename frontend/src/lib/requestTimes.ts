/**
 * Which requests were slow or failed, and on which page. The browser keeps the
 * time of every request by itself, so nothing is wrapped and nothing can go wrong
 * with the request. Only an address pattern leaves the browser: never an id, a
 * search text or a token. Safari does not tell the answer's status, so requests
 * that failed there are not counted in `failed_n`.
 */
export type SlowRequest = { page: string; device: "phone" | "desktop"; path: string; slow_n: number; failed_n: number; worst_ms: number };
export type RequestTimes = {
  n: number;
  over_1500: number;
  over_2000: number;
  failed_n: number;
  slow: SlowRequest[];
};
export type RequestEntry = { name: string; initiatorType: string; startTime: number; duration: number; responseStatus?: number };

export const SLOW_REQUEST_MS = 3_000;
/** Longer than this is a computer that slept or a phone that was locked, not a wait. */
export const LONGEST_WAIT_MS = 60_000;
const MAX_SLOW_ROWS = 50;

const WORD = /^([a-z][a-zA-Z]*([-_][a-z][a-zA-Z]*)*|v\d)$/;
const LONGEST_WORD = 40;

/** Null for anything that is not a question to one of our own servers. */
export function requestPattern(address: string, ownOrigin: string): string | null {
  let url: URL;
  try {
    url = new URL(address, ownOrigin);
  } catch {
    return null;
  }
  if (url.origin !== ownOrigin && !url.pathname.includes("/api/")) return null;
  if (/\.[a-z0-9]{2,5}$/i.test(url.pathname) || url.pathname.endsWith("/page-speed")) return null;
  const parts = url.pathname.split("/").filter(Boolean).map((part) => (WORD.test(part) && part.length <= LONGEST_WORD ? part : ":id"));
  return `/${parts.join("/")}`.slice(0, 120);
}

export function createRequestTimes(deps: { pageAt: (ms: number) => string | null; isPhone: () => boolean; ownOrigin: string }) {
  let totals: RequestTimes = { n: 0, over_1500: 0, over_2000: 0, failed_n: 0, slow: [] };
  let slowRows = new Map<string, SlowRequest>();

  return {
    note(entry: RequestEntry) {
      if (entry.initiatorType !== "fetch" && entry.initiatorType !== "xmlhttprequest") return;
      const ms = Math.round(entry.duration);
      if (!(ms >= 0) || ms > LONGEST_WAIT_MS) return;
      const path = requestPattern(entry.name, deps.ownOrigin);
      const page = path && deps.pageAt(entry.startTime);
      if (!path || !page) return;
      const isFailed = (entry.responseStatus ?? 0) >= 500;
      const isSlow = ms >= SLOW_REQUEST_MS;
      totals.n += 1;
      if (ms >= 1_500) totals.over_1500 += 1;
      if (ms >= 2_000) totals.over_2000 += 1;
      if (isFailed) totals.failed_n += 1;
      if (!isSlow && !isFailed) return;
      const device = deps.isPhone() ? "phone" : "desktop";
      const key = `${device} ${page} ${path}`;
      let row = slowRows.get(key);
      if (!row) {
        if (slowRows.size >= MAX_SLOW_ROWS) return;
        row = { page, device, path, slow_n: 0, failed_n: 0, worst_ms: 0 };
        slowRows.set(key, row);
      }
      if (isSlow) row.slow_n += 1;
      if (isFailed) row.failed_n += 1;
      row.worst_ms = Math.max(row.worst_ms, ms);
    },

    take(): RequestTimes | null {
      if (totals.n === 0) return null;
      const taken = { ...totals, slow: [...slowRows.values()] };
      totals = { n: 0, over_1500: 0, over_2000: 0, failed_n: 0, slow: [] };
      slowRows = new Map();
      return taken;
    },
  };
}

/** Hands every finished request to `note`, also those from before this ran. A hidden tab runs slowly, so its requests are left out. */
export function watchRequestTimes(note: (entry: RequestEntry) => void): void {
  try {
    new PerformanceObserver((seen) => {
      if (document.hidden) return;
      for (const entry of seen.getEntries()) note(entry as unknown as RequestEntry);
    }).observe({ type: "resource", buffered: true });
  } catch { }
}
