
export const BUILD_ID_META = "houzs-build-id";

export function readBuildId(doc: Document | undefined): string {
  const value = doc?.querySelector(`meta[name="${BUILD_ID_META}"]`)?.getAttribute("content")?.trim();
  return value ? value : "dev";
}

export const BUILD_ID = readBuildId(typeof document === "undefined" ? undefined : document);

const JUST_RELEASED_MS = 10 * 60_000;

/** A build id is its build time in base 36 (vite.config.ts). */
export function isJustReleased(now: number, buildId = BUILD_ID): boolean {
  return Math.abs(now - parseInt(buildId, 36)) < JUST_RELEASED_MS;
}
