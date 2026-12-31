
import { useEffect, useRef, useState } from "react";
import { readBuildId } from "../lib/buildId";

/** The build id in version.json, or null when the answer is anything else: a site
    without the file answers with the app's own page, which must never read as a
    new build. Exported for the unit test. */
export function latestBuildIdFrom(body: string): string | null {
  try {
    const version = (JSON.parse(body) as { version?: unknown } | null)?.version;
    return typeof version === "string" && version.trim() ? version.trim() : null;
  } catch {
    return null;
  }
}

function bootBuildId(): string | null {
  if (typeof document === "undefined") return null;
  const id = readBuildId(document);
  return id !== "dev" ? id : null;
}

export interface VersionCheckOptions {
  routeKey: string | null;
  intervalMs?: number;
}

/** Poll the deployed version.json for a new build id. Returns
    `updateReady` once a newer build is live; the caller decides when to reload
    (we never reload from under the operator). Pauses while the tab is hidden.

    The cadence was 5 minutes and that lost the race it exists to win. `main`
    takes roughly 30-70 merges a day, App.tsx code-splits 100+ routes, and every
    route the tab has NOT visited yet is a chunk that disappears on the next
    deploy — so the operator's odds of being warned before clicking into one
    were poor, and the audit caught five 404-then-reload "flashes" in a single
    session. Sixty seconds plus a check on every navigation narrows that window
    to about one click, and each check is one small same-origin GET of
    version.json. Cost, since nobody measured it before: an operator making N
    navigations in a minute now issues N+1 of those GETs instead of 0.2. */
export function useVersionCheck(
  { routeKey, intervalMs = 60_000 }: VersionCheckOptions,
): { updateReady: boolean; version: string | null } {
  const [version, setVersion] = useState<string | null>(null);
  const updateReady = version !== null;
  const checkNow = useRef<() => void>(() => {});

  useEffect(() => {
    const boot = bootBuildId();
    if (!boot) return;
    let stopped = false;

    const check = async () => {
      if (stopped || document.hidden || updateReady) return;
      try {
        const res = await fetch(`/version.json?_=${Date.now()}`, { cache: "no-store" });
        if (!res.ok) return;
        const latest = latestBuildIdFrom(await res.text());
        if (latest && latest !== boot) {
          setVersion(latest);
          stopped = true;
        }
      } catch {
      }
    };

    const id = window.setInterval(() => {
      void check();
    }, intervalMs);
    const onVis = () => {
      if (!document.hidden) void check();
    };
    document.addEventListener("visibilitychange", onVis);
    checkNow.current = () => { void check(); };
    void check();

    return () => {
      stopped = true;
      checkNow.current = () => {};
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [intervalMs, updateReady]);

  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) { mounted.current = true; return; }
    checkNow.current();
  }, [routeKey]);

  return { updateReady, version };
}
