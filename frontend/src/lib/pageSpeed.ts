import { createRequestTimes, watchRequestTimes, type RequestEntry, type RequestTimes } from "./requestTimes";

/**
 * How long each page takes until its figures are on the screen. The browser adds
 * the times up and sends the sums every few minutes. Only a page pattern leaves
 * the browser: never an id, a search text or a token.
 *
 * A page is open from the moment the address changes (first load: from the start
 * of the page load) until its requests are answered, drawn, and no new one has
 * started for half a second. The first screen also waits for a request that left
 * before the screen had a name. Requests after that (badges, polls) are not counted,
 * nor are the ones held back until the screen is done (sideRequests.ts).
 */
export type PageSpeedRow = {
  page: string;
  device: "phone" | "desktop";
  n: number;
  total_ms: number;
  worst_ms: number;
  slow_n: number;
  stuck_n: number;
};

export const QUIET_MS = 500;
export const SLOW_MS = 3_000;
export const STUCK_MS = 15_000;
export const GIVE_UP_MS = 60_000;
export const SEND_EVERY_MS = 5 * 60_000;
const MAX_ROWS = 100;

type Opening = { page: string; startedAt: number; busy: number; doneAt: number };

export type PageSpeedDeps = {
  send: (rows: PageSpeedRow[], leaving: boolean, requests: RequestTimes | null) => void;
  isPhone: () => boolean;
  now: () => number;
  afterPaint: (run: () => void) => void;
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
  ownOrigin?: string;
};

/** How long to wait for the browser to draw before going on without it. */
export const FRAME_WAIT_MS = 250;

/**
 * Runs `run` once: after the next drawn frame, or after FRAME_WAIT_MS when none
 * comes. A window that is not being drawn (covered by another) gets no frame and
 * is not always called hidden, so an ordinary page was written down as stuck.
 */
export function afterPaintOrWait(
  frame: (run: () => void) => unknown,
  setTimer: (run: () => void, ms: number) => unknown,
  run: () => void,
) {
  let ran = false;
  const once = () => { if (!ran) { ran = true; run(); } };
  frame(() => frame(once));
  setTimer(once, FRAME_WAIT_MS);
}

export function createPageSpeed(deps: PageSpeedDeps) {
  const sums = new Map<string, PageSpeedRow>();
  let opening: Opening | null = null;
  let quietTimer: unknown = null;
  let giveUpTimer: unknown = null;
  let visits: { at: number; page: string | null }[] = [];
  let beforeFirstPage: Set<{ end?: () => void }> | null = new Set();

  const showPage = (page: string | null, at: number) => {
    visits = [{ at, page }, ...visits].slice(0, 20);
  };
  const pageAt = (ms: number) => visits.find((visit) => visit.at <= ms)?.page ?? null;
  const requests = createRequestTimes({ pageAt, isPhone: deps.isPhone, ownOrigin: deps.ownOrigin ?? "" });

  const stopTimers = () => {
    if (quietTimer !== null) deps.clearTimer(quietTimer);
    if (giveUpTimer !== null) deps.clearTimer(giveUpTimer);
    quietTimer = giveUpTimer = null;
  };

  const add = (page: string, ms: number) => {
    const device = deps.isPhone() ? "phone" : "desktop";
    const key = `${device} ${page}`;
    let row = sums.get(key);
    if (!row) {
      if (sums.size >= MAX_ROWS) return;
      row = { page, device, n: 0, total_ms: 0, worst_ms: 0, slow_n: 0, stuck_n: 0 };
      sums.set(key, row);
    }
    const whole = Math.min(GIVE_UP_MS, Math.max(0, Math.round(ms)));
    row.n += 1;
    row.total_ms += whole;
    row.worst_ms = Math.max(row.worst_ms, whole);
    if (whole > SLOW_MS) row.slow_n += 1;
    if (whole >= STUCK_MS) row.stuck_n += 1;
  };

  const finish = (at: number) => {
    if (!opening) return;
    add(opening.page, at - opening.startedAt);
    opening = null;
    stopTimers();
  };

  const waitForQuiet = (mine: Opening) => {
    if (quietTimer !== null) deps.clearTimer(quietTimer);
    quietTimer = deps.setTimer(() => {
      quietTimer = null;
      if (opening === mine && mine.busy === 0) finish(mine.doneAt);
    }, QUIET_MS);
  };

  const countFor = (mine: Opening): () => void => {
    mine.busy += 1;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      deps.afterPaint(() => {
        mine.busy -= 1;
        if (opening !== mine) return;
        mine.doneAt = deps.now();
        if (mine.busy === 0) waitForQuiet(mine);
      });
    };
  };

  return {
    openPage(page: string | null, startedAt: number = deps.now()) {
      if (opening && deps.now() - opening.startedAt > SLOW_MS) finish(deps.now());
      opening = null;
      stopTimers();
      showPage(page, startedAt);
      if (!page) return;
      const mine: Opening = { page, startedAt, busy: 0, doneAt: startedAt };
      opening = mine;
      if (startedAt === 0) for (const request of beforeFirstPage ?? []) request.end = countFor(mine);
      beforeFirstPage = null;
      giveUpTimer = deps.setTimer(() => { if (opening === mine) finish(deps.now()); }, GIVE_UP_MS);
      deps.afterPaint(() => {
        if (opening !== mine) return;
        mine.doneAt = Math.max(mine.doneAt, deps.now());
        if (mine.busy === 0) waitForQuiet(mine);
      });
    },

    renamePage(page: string | null) {
      if (!opening) { this.openPage(page); return; }
      showPage(page, opening.startedAt);
      if (page) opening.page = page;
      else { opening = null; stopTimers(); }
    },

    showPage: (page: string | null) => showPage(page, deps.now()),

    noteRequest: (entry: RequestEntry) => requests.note(entry),

    requestStarted(): () => void {
      if (opening) return countFor(opening);
      const early = beforeFirstPage;
      if (!early) return () => {};
      const request: { end?: () => void } = {};
      early.add(request);
      return () => { early.delete(request); request.end?.(); };
    },

    tabHidden() {
      opening = null;
      stopTimers();
      this.flush(true);
    },

    flush(leaving: boolean) {
      const asked = requests.take();
      if (sums.size === 0 && !asked) return;
      const rows = [...sums.values()];
      sums.clear();
      deps.send(rows, leaving, asked);
    },
  };
}

/**
 * Wires the meter to the real browser. Call once, before the app is drawn, in
 * production only. `pageOf` turns a path into its pattern (/orders/:id) and
 * answers null for pages that are not measured (sign-in, public links).
 *
 * The router calls pushState the moment someone clicks, before the new page is
 * drawn, so the time includes drawing it, and the page's own requests always
 * belong to it. Nothing here may ever stop a click from working.
 */
export function startPageSpeed(o: {
  send: PageSpeedDeps["send"];
  isPhone: () => boolean;
  pageOf: (path: string) => string | null;
}) {
  const quietly = (run: () => void) => { try { run(); } catch { } };
  const speed = createPageSpeed({
    send: (rows, leaving, requests) => quietly(() => o.send(rows, leaving, requests)),
    isPhone: o.isPhone,
    now: () => performance.now(),
    // eslint-disable-next-line houzs/no-imperative-timers -- one short wait for a window that is not being drawn
    afterPaint: (run) => afterPaintOrWait((f) => requestAnimationFrame(f), (f, ms) => window.setTimeout(f, ms), run),
    // eslint-disable-next-line houzs/no-imperative-timers -- the meter's quiet period and give-up limit, both cleared by it
    setTimer: (run, ms) => window.setTimeout(run, ms),
    clearTimer: (timer) => window.clearTimeout(timer as number),
    ownOrigin: location.origin,
  });

  let path = location.pathname;
  const moved = (how: "push" | "replace") => quietly(() => {
    if (location.pathname === path) return;
    path = location.pathname;
    if (document.hidden) { speed.showPage(o.pageOf(path)); return; }
    if (how === "push") speed.openPage(o.pageOf(path));
    else speed.renamePage(o.pageOf(path));
  });
  const push = history.pushState, replace = history.replaceState;
  history.pushState = function (...args: Parameters<History["pushState"]>) { push.apply(this, args); moved("push"); };
  history.replaceState = function (...args: Parameters<History["replaceState"]>) { replace.apply(this, args); moved("replace"); };
  window.addEventListener("popstate", () => moved("push"), true);

  document.addEventListener("visibilitychange", () => { if (document.hidden) speed.tabHidden(); });
  window.addEventListener("pagehide", () => speed.tabHidden());
  // eslint-disable-next-line houzs/no-imperative-timers -- sends the sums every few minutes for the life of the tab; nothing is fetched to poll
  window.setInterval(() => speed.flush(false), SEND_EVERY_MS);
  if (!document.hidden) quietly(() => speed.openPage(o.pageOf(path), 0));
  else quietly(() => speed.showPage(o.pageOf(path)));
  watchRequestTimes((entry) => quietly(() => speed.noteRequest(entry)));
  return speed;
}
