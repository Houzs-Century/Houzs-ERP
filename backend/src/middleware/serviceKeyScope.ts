import type { Env } from "../types";

export type ServiceKey = "dashboard" | "connect";

const CONNECT_READS = [/^\/api\/users$/, /^\/api\/users\/\d+\/companies$/];
const READ_METHODS = new Set(["GET", "HEAD"]);

/**
 * What a static service key may reach (security audit ERP-27). The Houzs Connect
 * key opens only what Connect calls: /api/connect/* and the two org-sync reads.
 * The dashboard key (CI smoke checks) reads only, unless the Worker sets
 * DASHBOARD_API_KEY_ALLOW_WRITES="1". Returns null when allowed, else a refusal.
 */
export function serviceKeyRefusal(
  env: Pick<Env, "DASHBOARD_API_KEY_ALLOW_WRITES">,
  key: ServiceKey,
  method: string,
  path: string,
): { status: 403; body: { error: string; code: string } } | null {
  const m = method.toUpperCase();
  if (key === "connect") {
    if (path.startsWith("/api/connect/")) return null;
    if (READ_METHODS.has(m) && CONNECT_READS.some((re) => re.test(path))) return null;
  } else if (READ_METHODS.has(m) || env.DASHBOARD_API_KEY_ALLOW_WRITES === "1") {
    return null;
  }
  return { status: 403, body: { error: "This service key cannot do that.", code: "service_key_scope" } };
}
