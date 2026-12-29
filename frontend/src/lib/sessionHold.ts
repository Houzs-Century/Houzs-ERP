import { readAuthToken } from "./authToken";

const SESSION_REFUSED = "Your session has expired. Please sign in again.";

export const NOTHING_SAVED = "Your session had ended, so nothing was saved. Please try again.";

const refusedListeners = new Set<() => void>();
const latest = new Map<string, () => Promise<unknown>>();
const shared = new Map<string, Promise<unknown>>();
const PRESSES = ["pointerdown", "keydown", "click"] as const;
let pressedSince = true;
let pageOpen = false;
let back: { promise: Promise<void>; resolve: () => void } | null = null;

export function onUnauthorized(fn: () => void): () => void {
  refusedListeners.add(fn);
  return () => refusedListeners.delete(fn);
}

export function tokenRefused(sent: string): void {
  if (sent && sent === readAuthToken()) for (const fn of refusedListeners) fn();
}

export async function endIfRefused(response: Response, authorization: string | null): Promise<void> {
  if (!authorization) return;
  const body = await response.clone().text().catch(() => "");
  if (body.includes(SESSION_REFUSED)) tokenRefused(authorization.replace(/^Bearer /, ""));
}

/** True while someone is signed in on this page; it then settles a change made by another tab itself. */
export function setPageOpen(open: boolean): void {
  pageOpen = open;
}

export function pageKeepsRows(fromAnotherTab: boolean): boolean {
  return back !== null || (fromAnotherTab && pageOpen);
}

export function requestsHeld(): boolean {
  return back !== null;
}

export function holdRequests(): void {
  if (back) return;
  let resolve = () => {};
  const promise = new Promise<void>((r) => { resolve = r; });
  back = { promise, resolve };
}

export function signedInAgain(): Promise<void> {
  return back?.promise ?? Promise.resolve();
}

/** A save that was under way when the session ended must not send itself after the sign-in. */
export function writesPaused(): boolean {
  return back !== null || !pressedSince;
}

function onPress(): void {
  pressedSince = true;
  for (const press of PRESSES) window.removeEventListener(press, onPress, true);
}

export function releaseRequests(): void {
  if (!back) return;
  pressedSince = false;
  for (const press of PRESSES) window.addEventListener(press, onPress, true);
  back.resolve();
  back = null;
}

export async function sendWhenSignedIn<T>(key: string, isRead: boolean, send: () => Promise<T>): Promise<T> {
  if (!isRead && writesPaused()) throw new Error(NOTHING_SAVED);
  if (!back) {
    try {
      return await send();
    } catch (e) {
      if (!requestsHeld() || (e as { status?: number } | null)?.status !== 401) throw e;
    }
    if (!isRead) {
      await signedInAgain();
      throw new Error(NOTHING_SAVED);
    }
  }
  latest.set(key, send);
  let waiting = shared.get(key);
  if (!waiting) {
    waiting = signedInAgain().then(() => {
      const run = latest.get(key) ?? send;
      latest.delete(key);
      shared.delete(key);
      return run();
    });
    shared.set(key, waiting);
  }
  return waiting as Promise<T>;
}
