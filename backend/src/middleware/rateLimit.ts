import type { Context } from "hono";
import type { Env } from "../types";
import { clearAuthAttempts, loginEmailKey, reserveAuthAttempt } from "../services/authAttempts";


const RL_PREFIX = "rl:";

type HeaderSource = { req: { header: (name: string) => string | undefined } };

/** Client IP from Cloudflare's edge headers. */
export function clientIp(c: HeaderSource): string {
  return (
    c.req.header("CF-Connecting-IP") ||
    c.req.header("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

const WORKER_SUBREQUEST_IP = "2a06:98c0:3600::103";
const PROXIED_CLIENT_IP_HEADER = "X-Houzs-Client-IP";

/**
 * The visitor's own address. Behind the same-origin Pages proxy
 * (frontend/functions/api) Cloudflare reports one shared subrequest address
 * for every visitor, so the proxy's forwarded address is used there, and one
 * visitor's limit no longer blocks everyone (security audit ERP-08). Another
 * Cloudflare Worker can forge that header, so a secret-guess limiter keyed on
 * it must also have an address-independent cap (services/authAttempts.ts).
 */
export function visitorIp(c: HeaderSource): string {
  const edge = clientIp(c);
  if (edge !== WORKER_SUBREQUEST_IP) return edge;
  return c.req.header(PROXIED_CLIENT_IP_HEADER)?.trim() || edge;
}

const keyFor = (bucket: string, key: string) =>
  `${RL_PREFIX}${bucket}:${key.replace(/[^a-zA-Z0-9._@:-]/g, "_")}`;

/** False when Cloudflare gave one shared address for many visitors and no visitor address was forwarded. */
export function isOwnAddress(address: string): boolean {
  return address !== WORKER_SUBREQUEST_IP && address !== "unknown";
}

/** The address one connection holds: an IPv6 line is given a whole /64, so its last four groups say nothing. */
export function addressBlock(address: string): string {
  if (!address.includes(":") || address.includes(".")) return address;
  const [head, tail] = address.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const gap = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array<string>(gap).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * Check + increment the limiter for (bucket, key). Returns a 429 Response the
 * caller should `return` immediately when over the cap, else null (allowed).
 * One database statement counts and compares, so a parallel burst cannot pass
 * the cap. A database error lets the call through: a caller that guards a
 * secret calls reserveAuthAttempt itself and refuses on error.
 */
export async function checkRateLimit(
  c: Context<{ Bindings: Env }>,
  bucket: string,
  key: string,
  max = 10,
  windowSec = 900,
): Promise<Response | null> {
  if (!key || c.env.KEPT_ARRIVED_AT) return null;
  try {
    const verdict = await reserveAuthAttempt(c.env.DB, keyFor(bucket, key), { max, windowSec }, Math.floor(Date.now() / 1000));
    if (verdict.allowed) return null;
    return c.json(
      { error: "Too many attempts. Please wait a few minutes and try again.", retryAfterSec: verdict.retryAfterSec },
      429,
    );
  } catch (e) {
    console.warn("[rate-limit] counter unavailable, allowing:", e);
    return null;
  }
}

/** Fire-and-forget reset on a successful attempt (clears the counter). */
export async function clearRateLimit(
  c: Context<{ Bindings: Env }>,
  bucket: string,
  key: string,
): Promise<void> {
  if (key) await clearAuthAttempts(c.env.DB, keyFor(bucket, key));
}

/** A new password starts with no wrong tries: the per-email cap and every address's cap for that email. */
export async function clearSignInBlocks(db: Env["DB"], email: string): Promise<void> {
  const address = email.toLowerCase().trim();
  await clearAuthAttempts(db, loginEmailKey(address));
  const prefix = keyFor("login", `${address}:`);
  try {
    await db.prepare(`DELETE FROM auth_attempts WHERE substr(key, 1, ?) = ?`).bind(prefix.length, prefix).run();
  } catch (e) {
    console.warn("[auth-attempts] clear failed", e);
  }
}
