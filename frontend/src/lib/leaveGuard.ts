
/** What a holder can do about its unsaved work when the person leaves (the rows moved on a report); a form that only its own
 *  Save keeps gives null. `save` says its own failure and answers false. */
export type GuardedWork = { save: () => Promise<boolean>; discard: () => void };
type Holder = { params: readonly string[]; work: GuardedWork | null };
const holders = new Map<symbol, Holder>();

/** What is unsaved: something typed, which leaving loses, or rows moved, which can be saved on the way out. */
export type Unsaved = { typed: boolean; moved: boolean };
export type LeaveAnswer = "save" | "discard" | "stay";
type Asker = (unsaved: Unsaved) => Promise<LeaveAnswer>;
let asker: Asker | null = null;
let onBack: ((e: PopStateEvent) => void) | null = null;
let pending: Promise<boolean> | null = null;
let unloadAllowed = false;
let pins = 0;

export function pinPlace(): () => void {
  pins += 1;
  let held = true;
  return () => {
    if (held) pins -= 1;
    held = false;
  };
}

export function placePinned(): boolean {
  return pins > 0;
}

/** Hold the guard until the returned release runs. Idempotent release. */
export function holdLeaveGuard(params: readonly string[], work: GuardedWork | null): () => void {
  const token = Symbol("leave-guard");
  holders.set(token, { params, work });
  return () => {
    holders.delete(token);
  };
}

export function leaveGuardActive(): boolean {
  return pins > 0 || holders.size > 0;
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

async function askThenAct(ask: Asker): Promise<boolean> {
  const works = [...holders.values()].map((h) => h.work);
  const answer = await ask({ typed: works.includes(null), moved: works.some((w) => w !== null) });
  if (answer === "stay") return false;
  for (const work of works) {
    if (answer === "discard") work?.discard();
    else if (work && !(await work.save())) return false;
  }
  return true;
}

/**
 * True when nothing is unsaved or the person chose to leave, with what can be
 * saved on the way out saved where they said so; a save that is refused keeps
 * them on the page. Choosing to leave drops every holder, so the move that
 * follows is not asked about a second time. Concurrent callers share one
 * dialog. With no bridge mounted there is nobody to ask, so the move goes
 * through rather than hanging.
 */
export async function confirmLeaving(): Promise<boolean> {
  if (pins > 0) return false;
  if (holders.size === 0 || asker === null) return true;
  pending ??= askThenAct(asker).finally(() => {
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
  return [...holders.values()].map((h) => h.params);
}

export function resetLeaveGuardForTests(): void {
  holders.clear();
  asker = null;
  onBack = null;
  pending = null;
  unloadAllowed = false;
  pins = 0;
}
