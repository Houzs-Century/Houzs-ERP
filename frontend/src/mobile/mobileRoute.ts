
import { resolveAlias } from "../lib/routeAliases";
import { isKnownStaffLocation } from "../routing/routeManifest";

/** Where a URL points, once resolved. */
export type MobileRoute =
  | { t: "home" }
  | { t: "tab"; tab: "profile" }
  | { t: "menu"; to: string; label: string }
  | { t: "so-detail"; docNo: string }
  | { t: "ds-detail"; dsNo: string }
  | { t: "document"; listTo: string; label: string; id: string }
  | { t: "record"; list: "/assr" | "/projects"; id: number }
  | { t: "locked"; label: string }
  | { t: "staff-page"; to: string }
  | { t: "not-found"; path: string };

/** Two addresses of the same kind of page: the same path but for the record it names. */
export function samePageOfAnother(a: string, b: string): boolean {
  const kind = (path: string) => normalisePath(path).replace(/\/(\d+|[0-9a-f-]{36})$/i, "/*");
  return kind(a) === kind(b);
}

/** `fullPage`: open the computer page there, where the phone has its own screen at the same address. */
export type MobileDestination = { to: string; label: string; fullPage?: true };

const SO_RESERVED_SEGMENTS = new Set(["new", "generate", "maintenance"]);

export const PHONE_DOCUMENT_LISTS = [
  "/scm/purchase-orders",
  "/scm/grns",
  "/scm/purchase-invoices",
  "/scm/purchase-returns",
  "/scm/delivery-orders",
  "/scm/sales-invoices",
  "/scm/delivery-returns",
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PHONE_VIEWS: Partial<Record<string, { param: string; views: readonly string[] }>> = {
  "/scm/accounting": { param: "tab", views: ["coa"] },
  "/assr": { param: "view", views: ["hub", "cases"] },
  "/projects": { param: "view", views: ["hub", "list", "calendar", "defects"] },
};

export function phoneScreenShows(location: string): boolean {
  const { path, query } = splitLocation(location);
  const rule = PHONE_VIEWS[path];
  if (!rule) return true;
  const asked = new URLSearchParams(query).get(rule.param);
  return !asked || rule.views.includes(asked);
}

function normalisePath(pathname: string): string {
  const path = (pathname || "/").split("?")[0].split("#")[0];
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

function splitLocation(location: string): { path: string; query: string } {
  const withoutHash = (location || "/").split("#")[0];
  const queryAt = withoutHash.indexOf("?");
  const rawPath = queryAt === -1 ? withoutHash : withoutHash.slice(0, queryAt);
  const query = queryAt === -1 ? "" : withoutHash.slice(queryAt + 1);
  return { path: normalisePath(rawPath), query };
}

function includesDeclaredQuery(requested: string, declared: string): boolean {
  const requestedParams = new URLSearchParams(requested);
  const declaredParams = new URLSearchParams(declared);
  for (const key of new Set(declaredParams.keys())) {
    const expected = declaredParams.getAll(key).sort();
    const actual = requestedParams.getAll(key).sort();
    if (actual.length !== expected.length) return false;
    if (expected.some((value, index) => actual[index] !== value)) return false;
  }
  return true;
}

/**
 * Whether a browser location names one declared mobile destination.
 *
 * Query-bearing destinations are distinct identities. In particular,
 * `/team?tab=members` must never match `/team?tab=departments`: those rows can
 * carry different gates and open different screens. A bare `/team` keeps the
 * existing default-to-first-tab behaviour. Destinations without a declared
 * query continue to tolerate incidental browser query parameters.
 */
export function mobileDestinationMatches(location: string, destination: string): boolean {
  const requested = splitLocation(location);
  const declared = splitLocation(destination);
  if (requested.path !== declared.path) return false;
  if (!declared.query) return true;
  if (!requested.query) return true;
  return includesDeclaredQuery(requested.query, declared.query);
}

function canonicalLocation(location: string): string {
  const { path, query } = splitLocation(location);
  const canonicalPath = resolveAlias(path) ?? path;
  return query ? `${canonicalPath}?${query}` : canonicalPath;
}

/**
 * @param location    Browser pathname + search + hash (query/hash tolerated).
 * @param visible     Destinations this user may open — MobileApp's already
 *                    permission-filtered menu + profile rows.
 * @param allKnown    Every destination the mobile app implements, gate ignored.
 *                    A path in here but not in `visible` is `locked`; a path in
 *                    neither is a `staff-page`: the same page the computer
 *                    shows, with the same guards, inside the phone's frame.
 */
export function resolveMobileRoute(
  location: string,
  visible: readonly MobileDestination[],
  allKnown: readonly MobileDestination[],
): MobileRoute {
  const canonical = canonicalLocation(location);
  const { path } = splitLocation(canonical);

  if (path === "/") return { t: "home" };

  if (path === "/profile") return { t: "tab", tab: "profile" };

  const match = (list: readonly MobileDestination[]) =>
    list.find((d) => mobileDestinationMatches(canonical, d.to));

  if (!phoneScreenShows(canonical)) return { t: "staff-page", to: canonical };

  const visibleHit = match(visible);
  if (visibleHit) return { t: "menu", to: visibleHit.to, label: visibleHit.label };

  const knownHit = match(allKnown);
  if (knownHit) return { t: "locked", label: knownHit.label };

  const soDeep = /^\/scm\/sales-orders\/([^/]+)$/.exec(path);
  if (soDeep && !SO_RESERVED_SEGMENTS.has(soDeep[1])) {
    const canSo = visible.some((d) => mobileDestinationMatches("/scm/sales-orders", d.to));
    if (!canSo) return { t: "locked", label: "Sales Orders" };
    try {
      return { t: "so-detail", docNo: decodeURIComponent(soDeep[1]) };
    } catch {
      return { t: "not-found", path };
    }
  }

  const dsDeep = /^\/scm\/ds\/([^/]+)$/.exec(path);
  if (dsDeep) {
    const canDs = visible.some((d) => mobileDestinationMatches("/scm/dead-stock", d.to));
    if (!canDs) return { t: "locked", label: "Dead & Extra Stock" };
    try {
      return { t: "ds-detail", dsNo: decodeURIComponent(dsDeep[1]) };
    } catch {
      return { t: "not-found", path };
    }
  }

  const listTo = PHONE_DOCUMENT_LISTS.find((list) => path.startsWith(`${list}/`));
  const id = listTo ? path.slice(listTo.length + 1) : "";
  if (listTo && UUID.test(id)) {
    const list = allKnown.find((d) => mobileDestinationMatches(listTo, d.to));
    if (list) {
      return visible.some((d) => mobileDestinationMatches(listTo, d.to))
        ? { t: "document", listTo, label: list.label, id }
        : { t: "locked", label: list.label };
    }
  }

  const record = /^(\/assr|\/projects)\/(\d+)$/.exec(path);
  if (record && visible.some((d) => d.to === record[1])) {
    return { t: "record", list: record[1] === "/assr" ? "/assr" : "/projects", id: Number(record[2]) };
  }

  return isKnownStaffLocation(path)
    ? { t: "staff-page", to: canonical }
    : { t: "not-found", path };
}
