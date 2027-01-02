import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { todayMyt } from "../vendor/scm/lib/dates";

/** A screen in view notices a new Malaysian day at most this long after midnight.
 *  A hidden tab waits until it is looked at, so tabs left open overnight do not
 *  all read the server at midnight. */
export const DAY_CHECK_MS = 30_000;

const readers = new Set<() => void>();
let ticker: ReturnType<typeof setInterval> | undefined;

function checkIfLookedAt(): void {
  if (document.visibilityState === "hidden") return;
  for (const tell of readers) tell();
}

function subscribe(tell: () => void): () => void {
  readers.add(tell);
  if (ticker === undefined) {
    // eslint-disable-next-line houzs/no-imperative-timers -- reads this device's clock, not the server; stopped with the last reader
    ticker = setInterval(checkIfLookedAt, DAY_CHECK_MS);
    document.addEventListener("visibilitychange", checkIfLookedAt);
    window.addEventListener("pageshow", checkIfLookedAt);
  }
  return () => {
    readers.delete(tell);
    if (readers.size > 0) return;
    clearInterval(ticker);
    ticker = undefined;
    document.removeEventListener("visibilitychange", checkIfLookedAt);
    window.removeEventListener("pageshow", checkIfLookedAt);
  };
}

const readToday = (): string => todayMyt();

/** Today in Malaysia (`YYYY-MM-DD`). The screen moves on by itself when the day
 *  does, so a page left open overnight never keeps yesterday as its today. */
export function useToday(): string {
  return useSyncExternalStore(subscribe, readToday);
}

/** A day or month that stands on `current` and follows it until another is
 *  picked; picking `current` again goes back to following. */
export function useFollowing(current: string): [string, (next: string) => void] {
  const [picked, setPicked] = useState<string | null>(null);
  const set = useCallback((next: string) => setPicked(next === current ? null : next), [current]);
  return [picked ?? current, set];
}

/** The day or month this page opened on. For a page that pays, posts, locks or
 *  takes typed figures: it stays there over midnight until the person moves it. */
export function useOpenedOn(current: string): string {
  const [opened] = useState(current);
  return opened;
}

/** Runs once each time the Malaysian day changes while the screen is open. */
export function useOnNewDay(today: string, run: (was: string) => void): void {
  const seen = useRef(today);
  useEffect(() => {
    const was = seen.current;
    seen.current = today;
    if (was !== today) run(was);
  });
}
