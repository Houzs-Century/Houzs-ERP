import { createRequestTimes, watchRequestTimes, type RequestEntry, type RequestTimes } from "./requestTimes";
import { splitOpening, type Wait, type WaitKind } from "./pageSplit";

/**
 * How long each page takes until its figures are on the screen. The browser adds
 * the times up and sends the sums every few minutes. Only a page pattern leaves
 * the browser: never an id, a search text or a token.
 *
 * A page is open from the moment the address changes (first load: from the start
 * of the page load) until its requests are answered, drawn, and no new one has
 * started for half a second. Requests after that (badges, polls) are not counted,
 * nor are the ones held back until the screen is done (sideRequests.ts).
 */
/** Sums over all openings, then over the slow ones alone. The rest of the time is what the three do not explain. */
export type PageSpeedParts = {
  server_ms: number;
  network_ms: number;
  code_ms: number;
  slow_ms: number;
  slow_server_ms: number;
  slow_network_ms: number;
  slow_code_ms: number;
};
export type PageSpeedRow = {
  page: string;
  device: "phone" | "desktop";
  n: number;
  total_ms: number;
  worst_ms: number;
  slow_n: number;
  stuck_n: number;
  parts: PageSpeedParts;
};

export const QUIET_MS = 500;
export const SLOW_MS = 3_000;
export const STUCK_MS = 15_000;
export const GIVE_UP_MS = 60_000;
export const SEND_EVERY_MS = 5 * 60_000;
const MAX_ROWS = 100;
const MAX_EARLIER = 200;
const NO_PARTS: PageSpeedParts = { server_ms: 0, network_ms: 0, code_ms: 0, slow_ms: 0, slow_server_ms: 0, slow_network_ms: 0, slow_code_ms: 0 };

type Opening = { page: string; startedAt: number; busy: number; doneAt: number; waits: Wait[] };

/** `earlier` is what was waited for before the meter ran. */
export type PageSpeedDeps = {
  send: (rows: PageSpeedRow[], leaving: boolean, requests: RequestTimes | null) => void;
  isPhone: () => boolean;
  now: () => number;
  afterPaint: (run: () => void) => void;
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
  ownOrigin?: string;
  earlier: Wait[];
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
  let earlier: Wait[] | null = [...deps.earlier];
  let quietTimer: unknown = null;
  let giveUpTimer: unknown = null;
  let visits: { at: number; page: string | null }[] = [];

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

  const add = ({ page, startedAt, waits }: Opening, ms: number) => {
    const device = deps.isPhone() ? "phone" : "desktop";
    const key = `${device} ${page}`;
    let row = sums.get(key);
    if (!row) {
      if (sums.size >= MAX_ROWS) return;
      row = { page, device, n: 0, total_ms: 0, worst_ms: 0, slow_n: 0, stuck_n: 0, parts: { ...NO_PARTS } };
      sums.set(key, row);
    }
    const whole = Math.min(GIVE_UP_MS, Math.max(0, Math.round(ms)));
    row.n += 1;
    row.total_ms += whole;
    row.worst_ms = Math.max(row.worst_ms, whole);
    const { server_ms, network_ms, code_ms } = splitOpening(waits, startedAt, startedAt + whole);
    row.parts.server_ms += server_ms;
    row.parts.network_ms += network_ms;
    row.parts.code_ms += code_ms;
    if (whole > SLOW_MS) {
      row.slow_n += 1;
      row.parts.slow_ms += whole;
      row.parts.slow_server_ms += server_ms;
      row.parts.slow_network_ms += network_ms;
      row.parts.slow_code_ms += code_ms;
    }
    if (whole >= STUCK_MS) row.stuck_n += 1;
  };

  const finish = (at: number) => {
    if (!opening) return;
    add(opening, at - opening.startedAt);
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

  return {
    openPage(page: string | null, startedAt: number = deps.now()) {
      if (opening && deps.now() - opening.startedAt > SLOW_MS) finish(deps.now());
      opening = null;
      stopTimers();
      showPage(page, startedAt);
      if (!page) return;
      const mine: Opening = { page, startedAt, busy: 0, doneAt: startedAt, waits: earlier ?? [] };
      earlier = null;
      opening = mine;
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

    requestStarted(kind: WaitKind, startedAt: number): (serverMs: number | null) => void {
      const wait: Wait = { kind, from: startedAt, to: null, serverMs: null };
      const answered = (serverMs: number | null) => { wait.to = deps.now(); wait.serverMs = serverMs; };
      const mine = opening;
      if (!mine) {
        if (earlier && earlier.length < MAX_EARLIER) earlier.push(wait);
        return answered;
      }
      mine.waits.push(wait);
      mine.busy += 1;
      let ended = false;
      return (serverMs) => {
        if (ended) return;
        ended = true;
        answered(serverMs);
        deps.afterPaint(() => {
          mine.busy -= 1;
          if (opening !== mine) return;
          mine.doneAt = deps.now();
          if (mine.busy === 0) waitForQuiet(mine);
        });
      };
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
  earlier: Wait[];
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
    earlier: o.earlier,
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
