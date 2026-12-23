import { useCallback, useEffect, useRef } from "react";

/** A blurred picker closes late so a click on its own list lands first. */
export const BLUR_DISMISS_MS = 150;

/**
 * WHY: a bare `setTimeout` in `onBlur` keeps running after the field unmounts,
 * and the setState it then makes reaches a torn-down document. In the browser
 * that is an invisible no-op; under jsdom it throws `window is not defined`
 * from React's scheduler, fails the shard that happened to hold the test, and
 * so blocks the frontend deploy for changes that never touched the field.
 * The pending timer is cleared on unmount, and a second blur replaces the
 * first rather than stacking.
 */
export function useBlurDismiss(): (dismiss: () => void) => void {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  return useCallback((dismiss: () => void) => {
    if (timer.current !== null) clearTimeout(timer.current);
    // eslint-disable-next-line houzs/no-imperative-timers -- the real delay the rule allows: a dismiss debounce, cleared in the useEffect cleanup above. This hook exists so the nine call sites stop writing their own uncleared one.
    timer.current = setTimeout(() => {
      timer.current = null;
      dismiss();
    }, BLUR_DISMISS_MS);
  }, []);
}
