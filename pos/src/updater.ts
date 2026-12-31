/**
 * When the till takes a newer version. A reload signs the cashier out and drops
 * the cart (both live in memory only), so it happens by itself only on the login
 * screen with nothing typed, nothing open, nothing touched since that screen came
 * up, nothing on its way and no sale still to be sent. Another window's update
 * never reloads this one: it waits here.
 */
export const CHECK_EVERY_MS = 2 * 60_000;
export const AWAY_MS = 2 * 60_000;
export const IDLE_MS = 10 * 60_000;
export const MIN_AGE_MS = 2 * 60 * 60_000;
export const SAVED_MS = 10_000;
export const LATER_MS = 30 * 60_000;
export const SIGN_OUT_LINE_AFTER_MS = 24 * 60 * 60_000;

const TRIED_KEY = "houzs-pos-version-tried";
const SINCE_KEY = "houzs-pos-newer-since";

export type Screen = "boot" | "setup" | "login" | "sell";
export type Worker = Pick<ServiceWorker, "postMessage">;
export type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type UpdaterDeps = {
  now: () => number;
  /** How long ago this page was loaded. */
  ageMs: () => number;
  visible: () => boolean;
  session: () => Store;
  local: () => Store;
  /** Sales saved here that the ERP has not confirmed. */
  pendingSales: () => Promise<number>;
  /** A save or upload on its way, or just finished. */
  working: () => boolean;
  /** Something typed, chosen or open on the screen. */
  inUse: () => boolean;
  /** The newer build's name; null when it does not say. */
  versionOf: (waiting: Worker | null) => Promise<string | null>;
  /** Ask the server for a newer version. */
  check: () => void;
  reload: () => void;
};

export function createUpdater(d: UpdaterDeps) {
  let screen: Screen = "boot";
  let waiting: Worker | null = null;
  /** Another window's update took over: this page runs on the old build. */
  let stale = false;
  let asked: "auto" | "press" | null = null;
  let since: number | null = null;
  let lastHand = d.now();
  let lastCheck = d.now();
  let hiddenAt: number | null = null;
  let cameBack = false;
  let touched = false;
  const listeners = new Set<() => void>();

  const newer = () => waiting !== null || stale;
  const tell = () => listeners.forEach((fn) => fn());
  const quiet = () => screen === "login" && d.visible() && !touched && !d.inUse() && !d.working();

  const known = () => {
    if (since !== null) return;
    try {
      since = Number(d.local().getItem(SINCE_KEY)) || d.now();
      d.local().setItem(SINCE_KEY, String(since));
    } catch {
      since = d.now();
    }
  };

  const apply = () => {
    if (waiting) waiting.postMessage({ type: "SKIP_WAITING" });
    else d.reload();
  };

  const check = () => {
    if (!d.visible()) return;
    lastCheck = d.now();
    d.check();
  };

  async function auto(): Promise<void> {
    if (!newer() || d.ageMs() < MIN_AGE_MS || !quiet()) return;
    try {
      if ((await d.pendingSales()) > 0) return;
      const version = await d.versionOf(waiting);
      if (version === null || !quiet() || asked !== null) return;
      if (d.session().getItem(TRIED_KEY) === version) return;
      d.session().setItem(TRIED_KEY, version);
    } catch {
      return; // the sales cannot be counted, or the tab cannot remember: no reload
    }
    asked = "auto";
    apply();
  }

  return {
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      fn();
      return () => listeners.delete(fn);
    },
    newer,
    newerForADay: () => newer() && since !== null && d.now() - since >= SIGN_OUT_LINE_AFTER_MS,
    /** Something "Restart now" would lose or cut off. */
    async unfinished(): Promise<boolean> {
      if (d.inUse() || d.working()) return true;
      return d.pendingSales().then((n) => n > 0, () => true);
    },
    /** "Restart now": the person asked. */
    restartNow(): void {
      if (!newer()) return;
      asked = "press";
      apply();
    },
    onScreen(next: Screen): Promise<void> {
      const from = screen;
      screen = next;
      if (from === next) return Promise.resolve();
      touched = false;
      check();
      return next === "login" && from !== "boot" ? auto() : Promise.resolve();
    },
    /** The registration's waiting worker, as it is found. */
    onWaiting(w: Worker | null): Promise<void> {
      if (w && w !== waiting && asked === "auto") asked = null;
      waiting = w;
      if (w) known();
      else if (!stale) {
        since = null;
        try { d.local().removeItem(SINCE_KEY); } catch { /* storage off */ }
      }
      tell();
      return cameBack ? auto() : Promise.resolve();
    },
    /** A new worker took this page over, asked here or by another window. */
    onControllerChange(): void {
      const mine = asked;
      asked = null;
      if (mine !== null && screen === "login" && (mine === "press" || (!touched && !d.inUse()))) { d.reload(); return; }
      if (mine === "auto") {
        try { d.session().removeItem(TRIED_KEY); } catch { /* storage off */ }
      }
      waiting = null;
      stale = true;
      known();
      tell();
    },
    onTouch(): void {
      touched = true;
    },
    onHand(): void {
      lastHand = d.now();
      cameBack = false;
    },
    onVisibility(): Promise<void> {
      if (!d.visible()) {
        hiddenAt = d.now();
        return Promise.resolve();
      }
      const away = hiddenAt === null ? 0 : d.now() - hiddenAt;
      hiddenAt = null;
      lastHand = d.now();
      check();
      if (away < AWAY_MS) return Promise.resolve();
      cameBack = true;
      return auto();
    },
    tick(): Promise<void> {
      if (!d.visible()) return Promise.resolve();
      if (d.now() - lastCheck >= CHECK_EVERY_MS) check();
      tell();
      return cameBack || d.now() - lastHand >= IDLE_MS ? auto() : Promise.resolve();
    },
  };
}

type Target = { closest: (s: string) => unknown; matches: (s: string) => boolean };

/** Something done on the screen, other than scrolling, moving or following a link. The
 *  new-version bar does not count. */
export function countsAsTouch(type: string, at: Target): boolean {
  if (at.closest("[data-update-bar]")) return false;
  if (type === "click" && at.closest("a[href]")) return false;
  return type !== "keydown" || at.matches("input, textarea, select, [contenteditable]");
}

type Probe = { querySelector: (s: string) => unknown; querySelectorAll: (s: string) => Iterable<unknown>; activeElement: unknown };
type Field = { tagName?: string; type?: string; value?: string; isConnected?: boolean };

/** Whether the screen holds anything a reload would throw away. Any doubt is a yes. */
export function screenInUse(doc: Probe, typed: Iterable<Field>): boolean {
  if (doc.querySelector(".pincard .dots i.on, .tile.selected")) return true;
  for (const el of doc.querySelectorAll('[role="dialog"]') as Iterable<{ checkVisibility?: () => boolean }>) {
    if (el.checkVisibility?.() !== false) return true;
  }
  const at = doc.activeElement as Field | null;
  if (at?.tagName === "INPUT" || at?.tagName === "TEXTAREA" || at?.tagName === "SELECT") return true;
  for (const el of typed) if (el.isConnected) return true;
  for (const el of doc.querySelectorAll("input, textarea") as Iterable<Field>) {
    // The email box is filled in from last time and the tick starts on; typing in either is caught above.
    if (el.value && el.type !== "email" && el.type !== "checkbox") return true;
  }
  return false;
}
