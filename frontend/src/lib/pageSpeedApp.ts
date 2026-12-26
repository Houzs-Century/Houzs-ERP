import { api } from "../api/client";
import { appSurfaceForPath } from "../routing/appSurface";
import { routePatternMatches, STAFF_ROUTE_PATTERNS } from "../routing/routeManifest";
import { isMobileViewportNow } from "../mobile/useIsMobile";
import { companyHeader } from "./activeCompany";
import { readAuthToken } from "./authToken";
import { startPageSpeed, type PageSpeedRow } from "./pageSpeed";
import { correlatedFetch, onRequestStarted } from "./requestCorrelation";

const paramCount = (pattern: string): number => pattern.split("/:").length - 1;
const EXACT_FIRST = [...STAFF_ROUTE_PATTERNS].sort((a, b) => paramCount(a) - paramCount(b));

let speed: ReturnType<typeof startPageSpeed> | null = null;
let firstPhoneScreenIsTheLoad = false;

/** The pattern of a staff page, or null for a page that is not measured. */
export function staffPagePattern(path: string): string | null {
  if (appSurfaceForPath(path) !== "staff") return null;
  return EXACT_FIRST.find((pattern) => routePatternMatches(pattern, path)) ?? null;
}

/** One name per kind of phone screen: never a document number, a row or a person. */
export function phoneScreenName(screen: { t: string; key?: string; kind?: string }, tab: string, path: string): string | null {
  if (screen.t === "staff-page") {
    const pattern = staffPagePattern(path);
    return pattern && `phone:staff-page${pattern}`;
  }
  const which = screen.t === "tab" ? tab : (screen.key ?? screen.kind);
  return which ? `phone:${screen.t}/${which}` : `phone:${screen.t}`;
}

function send(rows: PageSpeedRow[]): void {
  const token = readAuthToken();
  if (!token) return;
  void correlatedFetch(`${api.baseUrl}/api/page-speed`, {
    method: "POST",
    keepalive: true,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...companyHeader(),
    },
    body: JSON.stringify({ rows }),
  }).catch(() => {});
}

/**
 * Call once at boot, before React renders. No-ops on dev builds and on the
 * pages.dev hosts (staging and previews). The phone shell does not change the
 * address between screens, so it names its own with `openPhoneScreen`.
 */
export function installPageSpeed(o: { phoneShell: () => boolean }): void {
  if (speed || !import.meta.env.PROD || window.location.hostname.endsWith(".pages.dev")) return;
  firstPhoneScreenIsTheLoad = !document.hidden && readAuthToken() !== null;
  speed = startPageSpeed({
    send,
    isPhone: () => isMobileViewportNow(),
    pageOf: (path) => (o.phoneShell() || !readAuthToken() ? null : staffPagePattern(path)),
  });
  onRequestStarted(speed.requestStarted);
}

/** Call from a layout effect, so it runs before the screen's own reads start. */
export function openPhoneScreen(name: string | null): void {
  if (!speed) return;
  speed.openPage(name, firstPhoneScreenIsTheLoad ? 0 : undefined);
  firstPhoneScreenIsTheLoad = false;
}
