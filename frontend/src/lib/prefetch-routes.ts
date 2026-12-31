
import { pageTable } from "./pageTable";

const IDLE_ROUTES = [
  "scm-2990-shell",
  "/scm/sales-orders",
  "/scm/sales-orders/:docNo",
  "/scm",
  "/scm/delivery-orders",
  "/scm/sales-invoices",
  "/my-cases",
  "/",
];

function routeKey(href: string): string {
  return href.split("?")[0];
}

interface NetworkInformation {
  saveData?: boolean;
  effectiveType?: string;
}

function connectionAllows(): boolean {
  const conn = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  if (!conn) return true;
  if (conn.saveData) return false;
  return conn.effectiveType !== "2g" && conn.effectiveType !== "slow-2g";
}

function whenIdle(cb: () => void): void {
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(cb);
  else window.setTimeout(cb, 1500);
}

interface Job {
  key: string;
  idle: boolean;
}

const prefetched = new Set<string>();
const queue: Job[] = [];
let running = false;

function pump(): void {
  if (running) return;
  if (!connectionAllows()) {
    for (const job of queue) prefetched.delete(job.key);
    queue.length = 0;
    return;
  }
  if (queue.length === 0) return;
  running = true;
  const start = () => {
    const job = queue.shift();
    if (!job) {
      running = false;
      return;
    }
    pageTable().chunks()
      .then((chunks) => chunks[job.key]?.())
      .catch(() => {
        prefetched.delete(job.key);
      })
      .then(() => {
        running = false;
        pump();
      });
  };
  if (queue[0].idle) whenIdle(start);
  else start();
}

function enqueue(key: string, idle: boolean): void {
  if (prefetched.has(key)) return;
  prefetched.add(key);
  if (idle) queue.push({ key, idle });
  else queue.unshift({ key, idle });
  pump();
}

const HOVER_INTENT_MS = 120;
let hoverTimer: number | null = null;

/**
 * Warm the chunk for `href` — call on sidebar link hover. Takes the link's `to`
 * verbatim (query and all); unknown paths are a no-op, so a nav entry with no
 * map entry is simply not prefetched.
 *
 * Only one link can be hovered at a time, so one shared timer is enough: each
 * new hover cancels the last, and a sweep across the rail resolves to the single
 * link the pointer settled on.
 */
export function prefetchRoute(href: string): void {
  if (hoverTimer !== null) window.clearTimeout(hoverTimer);
  hoverTimer = window.setTimeout(() => {
    hoverTimer = null;
    enqueue(routeKey(href), false);
  }, HOVER_INTENT_MS);
}

/** Queue the idle warm list. Called once from the app shell (Layout). */
export function prefetchTopRoutes(): void {
  for (const key of IDLE_ROUTES) enqueue(key, true);
}

/**
 * Warm the "New document" form chunk for a list the operator is currently on —
 * call with the list pathname (the SCM shell does this on every navigation). The
 * create route is always `<listpath>/new`, so we derive the key rather than keep
 * a second table; `enqueue` no-ops when that key isn't a known chunk (a detail
 * page, a list with no create form). Idle, not urgent: the operator is reading
 * the list, and the New click is a beat away — this only tries to have already
 * paid for it, exactly like the hover warm.
 */
export function prefetchDocCreate(listPathname: string): void {
  enqueue(`${listPathname}/new`, true);
}
