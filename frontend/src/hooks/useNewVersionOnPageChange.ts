import { useEffect, useRef, useState } from "react";
import type { watchNewVersionMoments } from "../lib/newVersionMoments";

/** Releases come many times a day: a tab takes a new one at most this often by itself. */
export const TAB_OLD_AFTER_MS = 2 * 60 * 60_000;
export const TRIED_VERSION_KEY = "version-reload-tried";
/** What counts as doing something on a screen (lib/appBusy.ts). */
export const DOING_EVENTS = ["click", "input", "change", "paste", "drop", "keydown"];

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
 * new one; until it has arrived nothing loads by itself. What the person does
 * meanwhile is kept and handed to it. A missed file is asked for again, and the
 * answer says so while it is missing.
 */
export function useNewVersionOnPageChange(
  { updateReady, version, pathname, reload = () => { window.location.reload(); } }:
    { updateReady: boolean; version: string | null; pathname: string; reload?: () => void },
): boolean {
  const [missed, setMissed] = useState(false);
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
  const early = useRef<Event[]>([]);
  const load = useRef(() => {});
  useEffect(() => {
    if (shown.current === opened) return;
    shown.current = opened;
    moments.current?.pageOpened();
  }, [opened]);

  useEffect(() => {
    let gone = false;
    let asking = false;
    const note = (e: Event) => { early.current.push(e); };
    const stopNoting = () => { for (const type of DOING_EVENTS) document.removeEventListener(type, note, true); };
    for (const type of DOING_EVENTS) document.addEventListener(type, note, true);
    load.current = () => {
      if (asking || moments.current) return;
      asking = true;
      void import("../lib/newVersionMoments").then((lazy) => {
        if (gone) return;
        stopNoting();
        moments.current = lazy.watchNewVersionMoments(() => latest.current, early.current.splice(0));
        setMissed(false);
      }).catch(() => { setMissed(true); }).finally(() => { asking = false; });
    };
    load.current();
    return () => {
      gone = true;
      stopNoting();
      moments.current?.stop();
      moments.current = null;
    };
  }, []);
  useEffect(() => {
    early.current.length = 0;
  }, [pathname]);
  useEffect(() => {
    load.current();
    moments.current?.look();
  }, [updateReady, version, pathname]);
  return missed;
}
