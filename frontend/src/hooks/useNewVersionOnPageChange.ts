import { useEffect, useRef } from "react";
import { leaveGuardActive } from "../lib/leaveGuard";
import { stillTalkingToServer } from "../lib/requestCorrelation";
import { hasTypedWork } from "../lib/unsavedWork";

/** Releases come many times a day: a tab takes a new one at most this often by itself. */
export const TAB_OLD_AFTER_MS = 2 * 60 * 60_000;

/** Nothing typed, moved, being saved or being fetched for the person would be lost by loading the page again. */
export function canTakeNewVersion(tabAgeMs: number): boolean {
  return tabAgeMs >= TAB_OLD_AFTER_MS
    && !document.hidden
    && !hasTypedWork()
    && !leaveGuardActive()
    && !stillTalkingToServer(tabAgeMs);
}

/** A tab left open all day kept the program of that morning, with every bug fixed since. The new one is taken as the person opens another page. */
export function useNewVersionOnPageChange(
  { updateReady, pathname, reload = () => { window.location.reload(); } }: { updateReady: boolean; pathname: string; reload?: () => void },
): void {
  const latest = useRef({ updateReady, reload });
  const shown = useRef(pathname);
  useEffect(() => {
    latest.current = { updateReady, reload };
  });
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    if (latest.current.updateReady && canTakeNewVersion(performance.now())) latest.current.reload();
  }, [pathname]);
}
