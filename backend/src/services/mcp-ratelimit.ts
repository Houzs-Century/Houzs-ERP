import type { Env } from "../types";

type Db = Env["DB"];

export const RATE_PER_MINUTE = 60;
export const RATE_PER_DAY = 3000;
export const RATE_LIMITED_NOTE = "rate limited";
export const TOO_MANY_PER_MINUTE = "Too many requests — wait a minute and try again.";
export const DAILY_LIMIT_REACHED = "Daily limit reached — the AI connector allows 3,000 lookups per person a day (UTC). Try again later, or use the ERP directly.";

export type CallCounts = { minute: number; day: number };

/** The refusal for these counts, or null when the call may go ahead. */
export function rateDecision(n: CallCounts): string | null {
  if (n.day >= RATE_PER_DAY) return DAILY_LIMIT_REACHED;
  if (n.minute >= RATE_PER_MINUTE) return TOO_MANY_PER_MINUTE;
  return null;
}

/** Shown when the counter itself cannot be read: the connector fails closed (owner security review 2026-12-14). */
export const COUNTER_DOWN = "The AI connector cannot check its usage limit just now, so it is not answering. Try again in a minute.";

const minuteBucket = (now: number): string => `m:${new Date(now).toISOString().slice(0, 16)}`;
const dayBucket = (now: number): string => `d:${new Date(now).toISOString().slice(0, 10)}`;

/**
 * Add `weight` to this subject's minute and day counters in ONE atomic statement and return the new totals
 * (INSERT ... ON CONFLICT DO UPDATE ... RETURNING, so parallel calls each see the count including themselves).
 */
export async function bumpCounters(db: Db, subject: string, now: number, weight: number): Promise<CallCounts> {
  const m = minuteBucket(now);
  const d = dayBucket(now);
  const rows = await db
    .prepare(
      `INSERT INTO mcp_rate_counters (subject, bucket, n, expires_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)
       ON CONFLICT (subject, bucket) DO UPDATE SET n = mcp_rate_counters.n + EXCLUDED.n
       RETURNING bucket, n`,
    )
    .bind(subject, m, weight, new Date(now + 2 * 60_000).toISOString(), subject, d, weight, new Date(now + 26 * 3600_000).toISOString())
    .all<Record<string, unknown>>();
  const got = new Map((rows.results ?? []).map((r) => [String(r.bucket), Number(r.n)]));
  const minute = got.get(m);
  const day = got.get(d);
  if (minute === undefined || day === undefined || !Number.isFinite(minute) || !Number.isFinite(day)) throw new Error("counter returned no totals");
  if (minute === weight) await db.prepare("DELETE FROM mcp_rate_counters WHERE subject = ? AND expires_at < ?").bind(subject, new Date(now).toISOString()).run();
  return { minute, day };
}

/** The counter subject of a person. */
export const personSubject = (userId: number): string => `u:${userId}`;

/**
 * Count `weight` reads for this subject and say whether it is over a limit (null = go ahead). The count and the
 * check are one atomic statement, so parallel calls cannot slip past; when the counter cannot be read the call
 * is refused (fails closed, owner security review 2026-12-14).
 */
export async function rateLimitRefusal(db: Db, subject: string, now: number, weight: number): Promise<string | null> {
  try {
    const n = await bumpCounters(db, subject, now, weight);
    return rateDecision({ minute: n.minute - weight, day: n.day - weight });
  } catch (e) {
    console.warn("[mcp] rate counter failed, call refused:", e instanceof Error ? e.message : String(e));
    return COUNTER_DOWN;
  }
}

/** Charge the reads a tool made beyond its first (all_pages, export_excel, summaries): the next call sees them. */
export async function chargeExtraReads(db: Db, subject: string, now: number, innerReads: number): Promise<void> {
  if (innerReads <= 1) return;
  try {
    await bumpCounters(db, subject, now, innerReads - 1);
  } catch (e) {
    console.warn("[mcp] rate counter failed to charge extra reads:", e instanceof Error ? e.message : String(e));
  }
}

/** OAuth endpoints, per client address: registrations and authorize redirects (owner security review 2026-12-14). */
export const OAUTH_LIMITS = { register: { minute: 10, day: 100 }, authorize: { minute: 30, day: 500 } } as const;

/** Whether this address is over the OAuth limit for `kind`; fails closed like the tool counter. */
export async function oauthThrottled(db: Db, kind: keyof typeof OAUTH_LIMITS, ip: string, now: number): Promise<boolean> {
  try {
    const n = await bumpCounters(db, `oauth-${kind}:${ip || "unknown"}`, now, 1);
    return n.minute > OAUTH_LIMITS[kind].minute || n.day > OAUTH_LIMITS[kind].day;
  } catch (e) {
    console.warn("[mcp] oauth counter failed, refused:", e instanceof Error ? e.message : String(e));
    return true;
  }
}

export const ANSWER_CACHE_TTL_MS = 30_000;
/** The heavy summaries keep an answer a little longer (round 4c, P4): still per person and per arguments. */
export const HEAVY_CACHE_TTL_MS = 60_000;
export const HEAVY_TOOLS: ReadonlySet<string> = new Set(["company_report", "outlet_sales", "inventory_summary", "after_sales_sla", "data_gaps"]);
/** How long one tool's answer may be served again to the same person with the same arguments. */
export const cacheTtlFor = (tool: string): number => (HEAVY_TOOLS.has(tool) ? HEAVY_CACHE_TTL_MS : ANSWER_CACHE_TTL_MS);
const ANSWER_CACHE_MAX = 300;

export class TtlCache<T> {
  private readonly m = new Map<string, { at: number; v: T; ttl: number }>();
  constructor(
    private readonly ttlMs: number,
    private readonly max: number,
  ) {}
  get(key: string, now: number): T | undefined {
    const hit = this.m.get(key);
    if (!hit) return undefined;
    if (now - hit.at >= hit.ttl) {
      this.m.delete(key);
      return undefined;
    }
    return hit.v;
  }
  set(key: string, v: T, now: number, ttlMs: number = this.ttlMs): void {
    this.m.delete(key);
    if (this.m.size >= this.max) {
      const oldest = this.m.keys().next().value;
      if (oldest !== undefined) this.m.delete(oldest);
    }
    this.m.set(key, { at: now, v, ttl: Math.min(ttlMs, this.ttlMs) });
  }
  get size(): number {
    return this.m.size;
  }
}

/** Arguments in a stable order, so {a,b} and {b,a} share a cache entry. */
export function stableArgs(args: Record<string, unknown>): string {
  return JSON.stringify(Object.keys(args).sort().map((k) => [k, args[k]]));
}

export const answerCacheKey = (userId: number, company: string | null, tool: string, args: Record<string, unknown>): string =>
  `${userId}|${company ?? ""}|${tool}|${stableArgs(args)}`;

type Cacheable = { result: { isError?: boolean }; status: number };
const answerCache = new TtlCache<unknown>(HEAVY_CACHE_TTL_MS, ANSWER_CACHE_MAX);

/** Run `make` unless the same person asked the same thing within `ttlMs` (30 s, 60 s for the heavy summaries); only successful answers are kept. */
export async function cachedAnswer<T extends Cacheable>(key: string, now: number, make: () => Promise<T>, ttlMs: number = ANSWER_CACHE_TTL_MS): Promise<T & { cached?: true }> {
  const hit = answerCache.get(key, now) as T | undefined;
  if (hit) return { ...hit, cached: true };
  const v = await make();
  if (!v.result.isError && v.status < 400) answerCache.set(key, v, now, ttlMs);
  return v;
}
