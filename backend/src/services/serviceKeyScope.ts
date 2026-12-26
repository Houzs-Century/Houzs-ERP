export type ServiceKey = "connect" | "shared";

const CONNECT: readonly [string, RegExp][] = [
  ["GET", /^\/api\/companies$/],
  ["GET", /^\/api\/users$/],
  ["GET", /^\/api\/users\/\d+\/companies$/],
  ["POST", /^\/api\/connect\/payments$/],
];

/**
 * The only reads the shared key has: what the deploy and staging smoke checks
 * read. Production was listened to on 26 Dec 2026 (14:08-18:07, ~17,000
 * requests) and nothing used the key, so nothing else depends on it. A new
 * tool wanting a read gets its own entry here, in a reviewed change.
 */
const SHARED_READS: readonly RegExp[] = [
  /^\/api\/scm\/suppliers$/,
  /^\/api\/scm\/mrp-lead-times$/,
];

/**
 * What a key that belongs to a system, not a person, may call.
 * Houzs Connect's key: its staff sync and its payment push, nothing else.
 * The older shared key: the same, plus the two smoke-check reads; never
 * anything else (allow-list since 26 Dec 2026; it was everything-but-a-list).
 */
export function serviceKeyAllows(key: ServiceKey, method: string, path: string): boolean {
  const verb = method === "HEAD" ? "GET" : method;
  const clean = path.replace(/\/+$/, "");
  if (CONNECT.some(([m, re]) => m === verb && re.test(clean))) return true;
  if (key === "connect" || verb !== "GET") return false;
  if (/%|\/\/|\/\.\.?(\/|$)/.test(clean)) return false;
  return SHARED_READS.some((re) => re.test(clean));
}
