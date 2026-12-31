import { useCallback, useEffect, useRef, useState } from "react";
import { runBeforeManualReload } from "../lib/beforeManualReload";
import { leaveGuardActive } from "../lib/leaveGuard";
import { lastSaveAt, stillTalkingToServer } from "../lib/requestCorrelation";
import { hasTypedWork, personIsBusy } from "../lib/unsavedWork";

/** Releases come many times a day: a tab takes a new one at most this often by itself. */
export const TAB_OLD_AFTER_MS = 2 * 60 * 60_000;
export const AWAY_AFTER_MS = 2 * 60_000;
export const IDLE_AFTER_MS = 10 * 60_000;
const IDLE_LOOK_EVERY_MS = 30_000;
export const TRIED_VERSION_KEY = "version-reload-tried";
const ACTIVITY = ["pointerdown", "touchstart", "keydown", "wheel", "scroll", "input", "change"];

/** Whether this tab may load `version` by itself. A refused store says no: without it a loop cannot be stopped. */
export function mayLoadByItself(version: string | null): boolean {
  if (version === null) return false;
  try {
    return sessionStorage.getItem(TRIED_VERSION_KEY) !== version;
  } catch {
    return false;
  }
}

function due(version: string | null): boolean {
  return Date.now() - performance.timeOrigin >= TAB_OLD_AFTER_MS && !document.hidden && mayLoadByItself(version);
}

const free = () => !personIsBusy();

function nothingUnsaved(): boolean {
  return !hasTypedWork() && !leaveGuardActive() && !stillTalkingToServer(performance.now());
}

/**
 * A tab left open all day kept the program of that morning, with every bug fixed
 * since. The new one is taken as the person opens another page, comes back after
 * a while away, or leaves the page alone.
 */
export function useNewVersionOnPageChange(
  { updateReady, version, pathname, reload = () => { window.location.reload(); } }:
    { updateReady: boolean; version: string | null; pathname: string; reload?: () => void },
): void {
  const latest = useRef({ updateReady, version, reload });
  useEffect(() => {
    latest.current = { updateReady, version, reload };
  });
  const came = useRef(false);

  const take = useCallback((free: () => boolean) => {
    const now = latest.current;
    if (!now.updateReady || now.version === null || !due(now.version) || !free()) return;
    try {
      sessionStorage.setItem(TRIED_VERSION_KEY, now.version);
    } catch {
      return;
    }
    runBeforeManualReload();
    now.reload();
  }, []);

  const [opened, setOpened] = useState(pathname);
  const shown = useRef(pathname);
  useEffect(() => {
    setOpened(pathname);
  }, [pathname]);
  useEffect(() => {
    if (shown.current === opened) return;
    shown.current = opened;
    take(nothingUnsaved);
  }, [opened, take]);

  useEffect(() => {
    if (updateReady && came.current) take(free);
  }, [updateReady, version, take]);

  useEffect(() => {
    let hiddenAt: number | null = document.hidden ? Date.now() : null;
    let activeAt = Date.now();
    const active = () => {
      activeAt = Date.now();
      came.current = false;
    };
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        came.current = false;
        return;
      }
      came.current = hiddenAt !== null && Date.now() - hiddenAt >= AWAY_AFTER_MS;
      hiddenAt = null;
      if (came.current) take(free);
    };
    const whenIdle = () => {
      const sinceSave = performance.now() - lastSaveAt();
      if (Date.now() - activeAt >= IDLE_AFTER_MS && sinceSave >= IDLE_AFTER_MS) take(free);
    };
    for (const type of ACTIVITY) document.addEventListener(type, active, { capture: true, passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    // eslint-disable-next-line houzs/no-imperative-timers -- idleness has no event; cleared in this cleanup
    const id = window.setInterval(whenIdle, IDLE_LOOK_EVERY_MS);
    return () => {
      for (const type of ACTIVITY) document.removeEventListener(type, active, { capture: true });
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(id);
    };
  }, [take]);
}
