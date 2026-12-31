import { useEffect, useRef, useState } from "react";
import { headStartFailed } from "../lib/lazyPage";
import type { watchNewVersionMoments } from "../lib/newVersionMoments";

/** Releases come many times a day: a tab takes a new one at most this often by itself. */
export const TAB_OLD_AFTER_MS = 2 * 60 * 60_000;
export const TRIED_VERSION_KEY = "version-reload-tried";

/** Whether this tab may load `version` by itself. A refused store says no: without it a loop cannot be stopped. */
export function mayLoadByItself(version: string | null): boolean {
  if (version === null) return false;
  try {
    return sessionStorage.getItem(TRIED_VERSION_KEY) !== version;
  } catch {
    return false;
  }
}

/**
 * A tab left open all day kept the program of that morning, with every bug fixed
 * since. lib/newVersionMoments.ts, loaded after the app, decides when to take the
 * new one; until it has arrived nothing loads by itself.
 */
export function useNewVersionOnPageChange(
  { updateReady, version, pathname, reload = () => { window.location.reload(); } }:
    { updateReady: boolean; version: string | null; pathname: string; reload?: () => void },
): void {
  const latest = useRef({ updateReady, version, reload });
  useEffect(() => {
    latest.current = { updateReady, version, reload };
  });
  const moments = useRef<ReturnType<typeof watchNewVersionMoments> | null>(null);

  const [opened, setOpened] = useState(pathname);
  const shown = useRef(pathname);
  useEffect(() => {
    setOpened(pathname);
  }, [pathname]);
  useEffect(() => {
    if (shown.current === opened) return;
    shown.current = opened;
    moments.current?.pageOpened();
  }, [opened]);

  useEffect(() => {
    let gone = false;
    void import("../lib/newVersionMoments").then((lazy) => {
      if (!gone) moments.current = lazy.watchNewVersionMoments(() => latest.current);
    }).catch(headStartFailed);
    return () => {
      gone = true;
      moments.current?.stop();
      moments.current = null;
    };
  }, []);
  useEffect(() => {
    moments.current?.look();
  }, [updateReady, version]);
}
