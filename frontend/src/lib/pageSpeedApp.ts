import { api, visibleThroughout } from "../api/client";
import { appSurfaceForPath } from "../routing/appSurface";
import { isMobileViewportNow } from "../mobile/useIsMobile";
import { companyHeader } from "./activeCompany";
import { readAuthToken, subscribeAuthTokenChange } from "./authToken";
import { startPageSpeed, type PageSpeedDeps } from "./pageSpeed";
import { bootWaits, serverTimeOf, type Wait } from "./pageSplit";
import { correlatedFetch } from "./requestCorrelation";
import { endedBeforeTheMeter, onRequestStarted } from "./requestMeter";
import type { EarlyScreen } from "./pageSpeedStart";

let speed: ReturnType<typeof startPageSpeed> | null = null;
let firstPhoneScreenIsTheLoad = false;

function sender(): PageSpeedDeps["send"] {
  const pages = import("./pageSpeedPages");
  const unsent = (e: unknown) => console.debug("page timings not sent", e);
  pages.catch(unsent);
  return (rows, _leaving, requests) => {
    const token = readAuthToken();
    if (!token) return;
    void pages
      .then(async ({ toPatternRequests, toPatternRows }) => {
        const named = toPatternRows(rows);
        if (named.length === 0 && !requests) return;
        await correlatedFetch(`${api.baseUrl}/api/page-speed`, {
          method: "POST",
          keepalive: true,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            ...companyHeader(),
          },
          body: JSON.stringify({ rows: named, ...(requests && { requests: toPatternRequests(requests) }) }),
        });
      })
      .catch(unsent);
  };
}

function waitsSoFar(): Wait[] {
  const ended = endedBeforeTheMeter().map(({ kind, from, to, timing }): Wait => ({ kind, from, to: to ?? null, serverMs: serverTimeOf(timing ?? null) }));
  try {
    const page = performance.getEntriesByType("navigation").at(0) as PerformanceNavigationTiming | undefined;
    const files = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    return [...bootWaits(page, files, location.origin), ...ended];
  } catch (e) {
    console.debug("the first screen's downloads are not timed", e);
    return ended;
  }
}

/**
 * Starts the meter. `pageSpeedStart.ts` calls it once the app is up, with the
 * phone screen that opened in the meantime. The phone shell does not change the
 * address between screens, so it names its own. Signing out empties the sums, so
 * they never go out under the next person's name.
 */
export function startMeter(o: { phoneShell: () => boolean; signedInAtBoot: boolean }, opened: EarlyScreen | null): void {
  if (speed) return;
  firstPhoneScreenIsTheLoad = o.phoneShell() && o.signedInAtBoot;
  subscribeAuthTokenChange(() => {
    firstPhoneScreenIsTheLoad = false;
    speed?.flush(false);
  });
  speed = startPageSpeed({
    send: sender(),
    earlier: waitsSoFar(),
    isPhone: () => isMobileViewportNow(),
    pageOf: (path) =>
      o.phoneShell() || !readAuthToken() || appSurfaceForPath(path) !== "staff" ? null : path,
  });
  if (opened) {
    if (!opened.first) firstPhoneScreenIsTheLoad = false;
    openPhoneScreen(opened.name, opened.at);
  }
  const { requestStarted } = speed;
  onRequestStarted((kind, startedAt) => {
    const answered = requestStarted(kind, startedAt);
    return (timing) => answered(serverTimeOf(timing));
  });
}

/**
 * The first screen counts from the page load, unless the tab was hidden or
 * someone signed in between: that time is not the page's.
 */
export function openPhoneScreen(name: string, at?: number): void {
  if (!speed || document.hidden) return;
  speed.openPage(name, firstPhoneScreenIsTheLoad && visibleThroughout(0) ? 0 : at);
  firstPhoneScreenIsTheLoad = false;
}
