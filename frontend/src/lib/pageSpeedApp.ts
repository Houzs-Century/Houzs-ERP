import { api, visibleThroughout } from "../api/client";
import { appSurfaceForPath } from "../routing/appSurface";
import { isMobileViewportNow } from "../mobile/useIsMobile";
import { companyHeader } from "./activeCompany";
import { readAuthToken, subscribeAuthTokenChange } from "./authToken";
import { startPageSpeed, type PageSpeedRow } from "./pageSpeed";
import { correlatedFetch, onRequestStarted } from "./requestCorrelation";

let speed: ReturnType<typeof startPageSpeed> | null = null;
let firstPhoneScreenIsTheLoad = false;

/** One name per kind of phone screen: never a document number, a row or a person. */
export function phoneScreenName(screen: { t: string; key?: string; kind?: string }, tab: string, path: string): string {
  if (screen.t === "staff-page") return `phone:staff-page${path}`;
  const which = screen.t === "tab" ? tab : (screen.key ?? screen.kind);
  return which ? `phone:${screen.t}/${which}` : `phone:${screen.t}`;
}

function sender(): (rows: PageSpeedRow[]) => void {
  const pages = import("./pageSpeedPages");
  const unsent = (e: unknown) => console.debug("page timings not sent", e);
  pages.catch(unsent);
  return (rows) => {
    const token = readAuthToken();
    if (!token) return;
    void pages
      .then(async ({ toPatternRows }) => {
        const named = toPatternRows(rows);
        if (named.length === 0) return;
        await correlatedFetch(`${api.baseUrl}/api/page-speed`, {
          method: "POST",
          keepalive: true,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            ...companyHeader(),
          },
          body: JSON.stringify({ rows: named }),
        });
      })
      .catch(unsent);
  };
}

/**
 * Call once at boot, before React renders. No-ops on dev builds and on the
 * pages.dev hosts (staging and previews). The phone shell does not change the
 * address between screens, so it names its own with `openPhoneScreen`. Signing
 * out empties the sums, so they never go out under the next person's name.
 */
export function installPageSpeed(o: { phoneShell: () => boolean }): void {
  if (speed || !import.meta.env.PROD || window.location.hostname.endsWith(".pages.dev")) return;
  firstPhoneScreenIsTheLoad = o.phoneShell() && Boolean(readAuthToken());
  subscribeAuthTokenChange(() => {
    firstPhoneScreenIsTheLoad = false;
    speed?.flush(false);
  });
  speed = startPageSpeed({
    send: sender(),
    isPhone: () => isMobileViewportNow(),
    pageOf: (path) =>
      o.phoneShell() || !readAuthToken() || appSurfaceForPath(path) !== "staff" ? null : path,
  });
  onRequestStarted(speed.requestStarted);
}

/**
 * Call from a layout effect, so it runs before the screen's own reads start.
 * The first screen counts from the page load, unless the tab was hidden or
 * someone signed in between: that time is not the page's.
 */
export function openPhoneScreen(name: string): void {
  if (!speed || document.hidden) return;
  speed.openPage(name, firstPhoneScreenIsTheLoad && visibleThroughout(0) ? 0 : undefined);
  firstPhoneScreenIsTheLoad = false;
}
