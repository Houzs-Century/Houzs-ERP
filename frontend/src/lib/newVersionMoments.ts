import { mayLoadByItself, TAB_OLD_AFTER_MS, TRIED_VERSION_KEY } from "../hooks/useNewVersionOnPageChange";
import { clearTouched, isPersonBusy, watchTouches } from "./appBusy";
import { runBeforeManualReload } from "./beforeManualReload";
import { leaveGuardActive } from "./leaveGuard";
import { lastSaveAt, stillTalkingToServer } from "./requestCorrelation";
import { hasTypedWork } from "./unsavedWork";

export const AWAY_AFTER_MS = 2 * 60_000;
export const IDLE_AFTER_MS = 10 * 60_000;
const IDLE_LOOK_EVERY_MS = 30_000;
const ACTIVITY = ["pointerdown", "touchstart", "keydown", "wheel", "scroll", "input", "change"];

type Newer = { updateReady: boolean; version: string | null; reload: () => void };

const nothingUnsaved = () => !hasTypedWork() && !leaveGuardActive() && !stillTalkingToServer(performance.now());

/**
 * Takes a newer release as another page opens, as the person comes back after a
 * while away, or once they leave the page alone. `look` asks again for a return
 * that is still untouched.
 */
export function watchNewVersionMoments(newer: () => Newer, earlier: Event[]) {
  const take = (free: () => boolean) => {
    const now = newer();
    if (!now.updateReady || now.version === null || !mayLoadByItself(now.version)) return;
    if (Date.now() - performance.timeOrigin < TAB_OLD_AFTER_MS || document.hidden || !free()) return;
    try {
      sessionStorage.setItem(TRIED_VERSION_KEY, now.version);
    } catch {
      return;
    }
    runBeforeManualReload();
    now.reload();
  };
  const free = () => !isPersonBusy();
  const stopTouches = watchTouches(earlier);
  let hiddenAt: number | null = document.hidden ? Date.now() : null;
  let activeAt = Date.now();
  let came = false;
  const active = () => {
    activeAt = Date.now();
    came = false;
  };
  const look = () => {
    if (came) take(free);
  };
  const onVisibility = () => {
    if (document.hidden) {
      hiddenAt = Date.now();
      came = false;
      return;
    }
    came = hiddenAt !== null && Date.now() - hiddenAt >= AWAY_AFTER_MS;
    hiddenAt = null;
    look();
  };
  const whenIdle = () => {
    const sinceSave = performance.now() - lastSaveAt();
    if (Date.now() - activeAt >= IDLE_AFTER_MS && sinceSave >= IDLE_AFTER_MS) take(free);
  };
  for (const type of ACTIVITY) document.addEventListener(type, active, { capture: true, passive: true });
  document.addEventListener("visibilitychange", onVisibility);
  // eslint-disable-next-line houzs/no-imperative-timers -- idleness has no event; cleared by stop
  const id = window.setInterval(whenIdle, IDLE_LOOK_EVERY_MS);
  return {
    look,
    pageOpened: () => {
      clearTouched();
      take(nothingUnsaved);
    },
    stop: () => {
      stopTouches();
      for (const type of ACTIVITY) document.removeEventListener(type, active, { capture: true });
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(id);
    },
  };
}
