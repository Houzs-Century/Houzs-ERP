import type { Context } from 'hono';
import type { Env } from '../../types';
import { visitorIp } from '../../middleware/rateLimit';

/** Unknown scan tokens one network (an IPv4 address or an IPv6 /64) may present per window (security audit ERP-20). */
export const MISS_MAX_PER_NETWORK = 30;
/** Unknown scan tokens all callers together may present per window before every batch holding one is refused. */
export const MISS_MAX_GLOBAL = 600;
export const MISS_WINDOW_SEC = 900;

const GLOBAL_KEY = 'rl:do_scan_miss:global';

/** The network a caller guesses from: an IPv4 address as is, an IPv6 address cut to its /64. */
export function networkOf(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

const networkKey = (c: Context<{ Bindings: Env }>) =>
  `rl:do_scan_miss:${networkOf(visitorIp(c)).replace(/[^a-zA-Z0-9._:/-]/g, '_')}`;

async function readCount(kv: KVNamespace, key: string): Promise<number> {
  const raw = await kv.get(key);
  const n = raw ? Number.parseInt(raw, 10) : 0;
  return Number.isFinite(n) ? n : 0;
}

/**
 * A batch that holds an unknown token is refused once the caller's network, or
 * everyone together, has presented too many unknown tokens. A batch of known
 * tokens always goes through, so a warehouse scanning real papers is never
 * stopped by somebody else's guessing. Each unknown token counts once, so a
 * batch of 60 guesses costs 60, not one read.
 */
export async function chargeUnknownTokens(c: Context<{ Bindings: Env }>, unknown: number): Promise<Response | null> {
  const kv = c.env.SESSION_CACHE;
  if (!kv || unknown <= 0) return null;
  const key = networkKey(c);
  let mine = 0;
  let all = 0;
  try {
    [mine, all] = await Promise.all([readCount(kv, key), readCount(kv, GLOBAL_KEY)]);
    await Promise.all([
      kv.put(key, String(mine + unknown), { expirationTtl: MISS_WINDOW_SEC }),
      kv.put(GLOBAL_KEY, String(all + unknown), { expirationTtl: MISS_WINDOW_SEC }),
    ]);
  } catch (e) {
    console.warn('[do-scan] unknown-token counter unavailable:', e);
  }
  if (mine + unknown > MISS_MAX_PER_NETWORK || all + unknown > MISS_MAX_GLOBAL) {
    return c.json(
      { error: 'Too many unknown QR codes. Please wait a few minutes and scan again.', retryAfterSec: MISS_WINDOW_SEC },
      429,
    );
  }
  return null;
}
