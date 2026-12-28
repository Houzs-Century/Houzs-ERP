
const holders = new Map<symbol, readonly string[]>();

type Asker = () => Promise<boolean>;
let asker: Asker | null = null;
let onBack: ((e: PopStateEvent) => void) | null = null;
let pending: Promise<boolean> | null = null;
let unloadAllowed = false;
let pinned = false;

export function pinPlace(): () => void {
  pinned = true;
  return () => {
    pinned = false;
  };
}

export function placePinned(): boolean {
  return pinned;
}

/** Hold the guard until the returned release runs. Idempotent release. */
export function holdLeaveGuard(params: readonly string[] = []): () => void {
  const token = Symbol("leave-guard");
  holders.set(token, params);
  return () => {
    holders.delete(token);
  };
}

export function leaveGuardActive(): boolean {
  return pinned || holders.size > 0;
}

/** The bridge registers how to ask (the app's confirm dialog). */
export function setLeaveGuardAsker(fn: Asker | null): void {
  asker = fn;
}

/**
 * Hears Back and Forward ahead of the router. Called before the router exists
 * (main.tsx), because Chrome runs the listeners on `window` in the order they
 * were added, `capture` or not: one added later hears of Back when the page has
 * already been left. The bridge says what to do.
 */
export function listenForBackFirst(): void {
  window.addEventListener("popstate", (e) => onBack?.(e), { capture: true });
}

export function setLeaveGuardBack(fn: ((e: PopStateEvent) => void) | null): void {
  onBack = fn;
}

/**
 * True when nothing is unsaved or the person chose to leave. Choosing to leave
 * drops every holder, so the move that follows is not asked about a second time.
 * Concurrent callers share one dialog. With no bridge mounted there is nobody
 * to ask, so the move goes through rather than hanging.
 */
export async function confirmLeaving(): Promise<boolean> {
  if (pinned) return false;
  if (holders.size === 0 || asker === null) return true;
  pending ??= asker().finally(() => {
    pending = null;
  });
  const leave = await pending;
  if (leave) holders.clear();
  return leave;
}

/** A reload the app is about to do on purpose, after asking in its own words
 *  (the company switch). Stops the browser asking a second time. */
export function allowNextUnload(): void {
  unloadAllowed = true;
}

export function shouldBlockUnload(): boolean {
  return holders.size > 0 && !unloadAllowed;
}

/** The query parameters each current holder named (lib/leaveGuardPlace.ts). */
export function heldPlaceParams(): Iterable<readonly string[]> {
  return holders.values();
}

export function resetLeaveGuardForTests(): void {
  holders.clear();
  asker = null;
  onBack = null;
  pending = null;
  unloadAllowed = false;
  pinned = false;
}
