export type ServiceKey = "connect" | "shared";

const CONNECT: readonly [string, RegExp][] = [
  ["GET", /^\/api\/companies$/],
  ["GET", /^\/api\/users$/],
  ["GET", /^\/api\/users\/\d+\/companies$/],
  ["POST", /^\/api\/connect\/payments$/],
];

const SHARED_READS: readonly RegExp[] = [
  /^\/api\/scm\/suppliers$/,
  /^\/api\/scm\/mrp-lead-times$/,
];

/**
 * What a key that belongs to a system, not a person, may call.
 * Houzs Connect's key: its staff sync and its payment push, nothing else.
 * The older shared key (SHARED_READS): the same, plus exactly what the deploy
 * and staging smoke checks read; never anything else. An allow-list since
 * 26 Dec 2026 (it was everything-but-a-deny-list); production was listened to
 * for four hours that day and nothing else used the key. A new tool wanting a
 * read gets its own SHARED_READS entry, in a reviewed change.
 */
export function serviceKeyAllows(key: ServiceKey, method: string, path: string): boolean {
  const verb = method === "HEAD" ? "GET" : method;
  const clean = path.replace(/\/+$/, "");
  if (CONNECT.some(([m, re]) => m === verb && re.test(clean))) return true;
  if (key === "connect" || verb !== "GET") return false;
  if (/%|\/\/|\/\.\.?(\/|$)/.test(clean)) return false;
  return SHARED_READS.some((re) => re.test(clean));
}
