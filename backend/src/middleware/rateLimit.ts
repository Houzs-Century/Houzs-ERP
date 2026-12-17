import type { Context } from "hono";
import type { Env } from "../types";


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

/**
 * Check + increment the limiter for (bucket, key). Returns a 429 Response the
 * caller should `return` immediately when over the cap, else null (allowed).
 */
export async function checkRateLimit(
  c: Context<{ Bindings: Env }>,
  bucket: string,
  key: string,
  max = 10,
  windowSec = 900,
): Promise<Response | null> {
  const kv = c.env.SESSION_CACHE;
  if (!kv || !key) return null;
  const fullKey = keyFor(bucket, key);

  let current = 0;
  try {
    const raw = await kv.get(fullKey);
    if (raw) {
      const n = Number.parseInt(raw, 10);
      if (Number.isFinite(n)) current = n;
    }
  } catch (e) {
    console.warn("[rate-limit] KV read failed, allowing:", e);
    return null;
  }

  if (current >= max) {
    return c.json(
      {
        error: "Too many attempts. Please wait a few minutes and try again.",
        retryAfterSec: windowSec,
      },
      429,
    );
  }

  try {
    await kv.put(fullKey, String(current + 1), { expirationTtl: windowSec });
  } catch (e) {
    console.warn("[rate-limit] KV write failed:", e);
  }
  return null;
}

/** Fire-and-forget reset on a successful attempt (clears the counter). */
export async function clearRateLimit(
  c: Context<{ Bindings: Env }>,
  bucket: string,
  key: string,
): Promise<void> {
  const kv = c.env.SESSION_CACHE;
  if (!kv || !key) return;
  try {
    await kv.delete(keyFor(bucket, key));
  } catch (e) {
    console.warn("[rate-limit] KV delete failed:", e);
  }
}
