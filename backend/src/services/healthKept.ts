import { sql } from "drizzle-orm";
import { getDb, type DB } from "../db/client";
import { getSupabaseService, isSupabaseConfigured } from "../db/supabase";
import { SLOW_ANSWER_MS } from "../routes/systemHealthDatabase";
import { reconcileLedger } from "../scm/lib/reconcile-ledger";
import type { Env } from "../types";
import { readMemoryHour, memoryNow, type MemorySample } from "./databaseMemory";
import type { DetailSection } from "./healthDetails";
import { demoCompanyId } from "./demoCompany";
import { readErrorList, type ErrorList } from "./healthErrors";
import type { HealthCheck } from "./healthHub";
import { SENSITIVE_ACTIONS } from "./own-history";
import { scrubError } from "./serviceHealth";
import { analyticsAccount, readServerCalls, serverCallsSection } from "./serverCalls";

const HOUR_MS = 3_600_000;
const CALLS_KEY = "health:server-calls";
const STOCK_KEY = "health:stock-check";
const MEMORY_KEY = "health:memory-hours";
const COUNTS_KEY = "health:change-counts";
const ERRORS_KEY = "health:week-errors";
const KEPT_READ_MS = 5_000;
const KEPT_SECONDS = 7 * 86_400;
const AGAIN_MS = 55 * 60_000;
const CALLS_STALE_MS = 3 * HOUR_MS;
const STOCK_STALE_MS = 36 * HOUR_MS;
const COUNTS_STALE_MS = 3 * HOUR_MS;
const STOCK_LIMIT_MS = 120_000;
const MEMORY_HOURS = 95;
const ISSUES_KEPT = 50;

/** 02:00 to 05:00 in Malaysia: the heavy readings run only then. */
export const NIGHT_HOURS_UTC = [18, 19, 20];

export type StockCheck = { tried_at: string; read_at: string | null; count: number; issues: Array<{ name: string; status: string }> };
type KeptCalls = { tried_at: string; section: DetailSection | null };
export type MemoryHour = { from: string; free: number | null; swap: number | null; load: number | null; connections: number | null; tight: boolean; note: string };
export type ChangeCounts = { at: string; audit_24h: number; audit_7d: number; sensitive_24h: number };
export type HealthKept = { calls: KeptCalls | null; stock: StockCheck | null; memory: MemoryHour[]; counts: ChangeCounts | null; errors: ErrorList | null };

const since = (at: string | null | undefined, nowMs: number) => (at ? nowMs - Date.parse(at) : Infinity);
const words = (e: unknown) => scrubError(e instanceof Error ? e.message : e);

async function readKept<T>(env: Env, key: string): Promise<T | null> {
  try {
    return env.SESSION_CACHE ? await within(env.SESSION_CACHE.get<T>(key, "json"), KEPT_READ_MS) : null;
  } catch (e) {
    console.error(`[health-hub] ${key}: ${words(e)}`);
    return null;
  }
}

const keep = (env: Env, key: string, value: unknown) => env.SESSION_CACHE?.put(key, JSON.stringify(value), { expirationTtl: KEPT_SECONDS });

export async function readHealthKept(env: Env): Promise<HealthKept> {
  const [calls, stock, memory, counts, errors] = await Promise.all([
    readKept<KeptCalls>(env, CALLS_KEY), readKept<StockCheck>(env, STOCK_KEY), readKept<MemoryHour[]>(env, MEMORY_KEY), readKept<ChangeCounts>(env, COUNTS_KEY),
    readKept<ErrorList>(env, ERRORS_KEY),
  ]);
  return { calls, stock, memory: memory ?? [], counts, errors };
}

export function callsSection(env: Env, kept: KeptCalls | null, nowMs: number): DetailSection {
  const none = { read_at: null, total: 0, rows: [] };
  if ("needs" in analyticsAccount(env)) return { ...none, status: "off", summary: "Not set up: the key to read Cloudflare's figures is missing" };
  if (!kept?.section) return { ...none, status: "not_measured", summary: kept ? "Cloudflare did not give the figures" : "Read once an hour; nothing read yet" };
  if (since(kept.section.read_at, nowMs) <= CALLS_STALE_MS) return kept.section;
  return { ...kept.section, status: "not_measured", summary: "Cloudflare gives no new figures. These are old" };
}

const notCounted = (kept: StockCheck | null) => (kept && !kept.read_at ? "The last try did not finish" : "Read once a night; nothing read yet");

export function stockCard(kept: StockCheck | null, nowMs: number): HealthCheck {
  const base = { key: "ledger", label: "Posted documents and stock" };
  if (!kept?.read_at) return { ...base, value: "Not measured", status: kept ? "warning" : "off", summary: notCounted(kept) };
  if (since(kept.read_at, nowMs) > STOCK_STALE_MS) return { ...base, value: "Not measured", status: "warning", summary: "The nightly check has not finished for more than a day" };
  if (!kept.count) return { ...base, value: "0", status: "ok", summary: "Each posted document has moved its stock. Checked once a night" };
  const named = kept.issues.slice(0, 5).map((i) => i.name).join(", ");
  return { ...base, value: String(kept.count), status: "warning", summary: `${kept.count} posted, but no stock moved`, detail: kept.count > 5 ? `${named} and ${kept.count - 5} more` : named };
}

export function stockRows(kept: StockCheck | null, nowMs: number): DetailSection["rows"] {
  const card = stockCard(kept, nowMs);
  const isOld = card.value === "Not measured";
  const last_at = kept?.read_at ?? null;
  return [
    { name: card.label, status: isOld ? "not_measured" : card.status, note: card.summary, last_at },
    ...(isOld ? [] : kept?.issues ?? []).map((i) => ({ name: i.name, status: "warning", note: `Status ${i.status}. Posted, but no stock moved`, last_at })),
  ];
}

const lowest = (all: Array<number | null>) => all.reduce((a, b) => (b !== null && (a === null || b < a) ? b : a), null);
const highest = (all: Array<number | null>) => all.reduce((a, b) => (b !== null && (a === null || b > a) ? b : a), null);

export function foldMemoryHour(from: string, samples: MemorySample[]): MemoryHour {
  const read = samples.map((s) => memoryNow(s, Date.parse(s.at))).filter((m) => m.ok);
  const sessions = samples.flatMap((s) => (s.sessions ? [s.sessions] : []));
  const most = sessions.flatMap((s) => s.groups).sort((a, b) => b.count - a.count).at(0);
  const longest = sessions.flatMap((s) => (s.longest ? [s.longest] : [])).sort((a, b) => b.seconds - a.seconds).at(0);
  const missed = samples.length - read.length;
  return {
    from,
    free: lowest(read.map((m) => m.leftPercent)),
    swap: highest(read.map((m) => m.swapUsedPercent)),
    load: highest(read.map((m) => m.load1)),
    connections: highest(read.map((m) => m.connections)),
    tight: read.some((m) => m.verdict === "warning"),
    note: [
      samples.length ? "" : "Nothing was recorded in this hour",
      missed ? `${missed} of ${samples.length} readings had no memory figure` : "",
      most ? `Most connections: ${most.account} through ${most.app}, ${most.state}: ${most.count}` : "",
      longest ? `Longest question ${longest.seconds} s: ${longest.shape}` : "",
    ].filter(Boolean).join(". "),
  };
}

export function memorySection(hours: MemoryHour[], readAt: string): DetailSection {
  if (!hours.length) return { status: "not_measured", summary: "Nothing has been recorded yet", read_at: null, total: 0, rows: [] };
  const rows = [...hours].sort((a, b) => b.from.localeCompare(a.from)).map((h) => ({
    from: h.from, status: (h.free === null ? "not_measured" : h.tight ? "warning" : "ok") as DetailSection["status"], free_percent: h.free, overflow_percent: h.swap,
    load: h.load === null ? "" : String(h.load), connections: h.connections, note: h.note,
  }));
  const tight = rows.filter((r) => r.status === "warning").length;
  const gaps = rows.filter((r) => r.status === "not_measured").length;
  const newest = rows[0]!.status;
  return {
    status: newest,
    summary: [`Short of memory in ${tight} of ${rows.length} hours`, gaps ? `${gaps} not measured` : "", "Warning below 10% free or above 70% of the overflow used"].filter(Boolean).join(". "),
    read_at: readAt,
    total: rows.length,
    rows,
  };
}

export function countsOf(kept: ChangeCounts | null, nowMs: number): Record<string, number> {
  if (!kept || since(kept.at, nowMs) > COUNTS_STALE_MS) return {};
  const { at: _at, ...counts } = kept;
  return counts;
}

async function isCalm(db: DB): Promise<boolean> {
  const t0 = Date.now();
  await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '2s'`);
    await tx.execute(sql`SELECT 1 AS x`);
  });
  return Date.now() - t0 < SLOW_ANSWER_MS;
}

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  const limit = AbortSignal.timeout(ms);
  return Promise.race([work, new Promise<never>((_, reject) => limit.addEventListener("abort", () => reject(new Error(`not finished in ${ms / 1000} s`))))]);
}

export const stockCheckDue = (kept: StockCheck | null, nowMs: number): boolean =>
  NIGHT_HOURS_UTC.includes(new Date(nowMs).getUTCHours()) && since(kept?.tried_at, nowMs) > AGAIN_MS && since(kept?.read_at, nowMs) > 12 * HOUR_MS;

async function refreshStock(env: Env, kept: StockCheck | null, nowMs: number): Promise<void> {
  if (!isSupabaseConfigured(env) || !stockCheckDue(kept, nowMs) || !(await isCalm(getDb(env)))) return;
  const tried_at = new Date(nowMs).toISOString();
  await keep(env, STOCK_KEY, { read_at: null, count: 0, issues: [], ...kept, tried_at });
  const found = await within(reconcileLedger(getSupabaseService(env), null), STOCK_LIMIT_MS);
  if (found.truncated) throw new Error("the lists are too long to read whole");
  const demo = await demoCompanyId(env);
  if (demo === "unknown") throw new Error("the demo company could not be looked up");
  const real = found.issues.filter((i) => i.companyId === null || i.companyId !== demo);
  const issues = real.slice(0, ISSUES_KEPT).map((i) => ({ name: `${i.docType} ${i.docNo}`, status: i.status }));
  await keep(env, STOCK_KEY, { tried_at, read_at: tried_at, count: real.length, issues } satisfies StockCheck);
}

async function refreshCalls(env: Env, kept: KeptCalls | null, nowMs: number): Promise<void> {
  const set = analyticsAccount(env);
  if ("needs" in set || since(kept?.tried_at, nowMs) < AGAIN_MS) return;
  const tried_at = new Date(nowMs).toISOString();
  await keep(env, CALLS_KEY, { section: kept?.section ?? null, tried_at } satisfies KeptCalls);
  await keep(env, CALLS_KEY, { tried_at, section: serverCallsSection(await readServerCalls(set.account), tried_at) } satisfies KeptCalls);
}

async function refreshMemory(env: Env, kept: MemoryHour[], nowMs: number): Promise<void> {
  const thisHour = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
  const wanted = Array.from({ length: MEMORY_HOURS }, (_, i) => new Date(thisHour - (i + 1) * HOUR_MS).toISOString());
  const next = wanted.find((from) => !kept.some((h) => h.from === from));
  if (!next) return;
  const hour = foldMemoryHour(next, await readMemoryHour(env, next.slice(0, 13)));
  await keep(env, MEMORY_KEY, [...kept.filter((h) => wanted.includes(h.from)), hour]);
}

async function refreshCounts(env: Env, kept: ChangeCounts | null, nowMs: number): Promise<void> {
  const db = getDb(env);
  if (since(kept?.at, nowMs) < AGAIN_MS || !(await isCalm(db))) return;
  const day = new Date(nowMs - 24 * HOUR_MS).toISOString();
  const week = new Date(nowMs - 7 * 24 * HOUR_MS).toISOString();
  const [r] = await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '2s'`);
    return tx.execute<{ audit_24h: number; audit_7d: number; sensitive_24h: number }>(sql`
      -- company-scope: how many changes were recorded, for the IT Hub: three counts, no row data
      SELECT count(*) FILTER (WHERE created_at >= ${day})::int AS audit_24h, count(*)::int AS audit_7d,
             count(*) FILTER (WHERE created_at >= ${day} AND ${sql.raw(SENSITIVE_ACTIONS)})::int AS sensitive_24h
        FROM public.audit_events WHERE created_at >= ${week}`);
  });
  await keep(env, COUNTS_KEY, { at: new Date(nowMs).toISOString(), ...r! } satisfies ChangeCounts);
}

async function refreshErrors(env: Env, kept: ErrorList | null, nowMs: number): Promise<void> {
  const db = getDb(env);
  if (since(kept?.at, nowMs) < AGAIN_MS || !(await isCalm(db))) return;
  const week = await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '2s'`);
    return readErrorList(tx as unknown as DB, 7, nowMs);
  });
  await keep(env, ERRORS_KEY, week);
}

/** Runs after the report has gone, never with it: what is read once an hour or once a night waits in the key store for the next report. */
export async function refreshHealthKept(env: Env, nowMs: number): Promise<void> {
  if (!env.SESSION_CACHE) return;
  const kept = await readHealthKept(env);
  const steps: Array<[string, () => Promise<void>]> = [
    ["memory hours", () => refreshMemory(env, kept.memory, nowMs)],
    ["server calls", () => refreshCalls(env, kept.calls, nowMs)],
    ["change counts", () => refreshCounts(env, kept.counts, nowMs)],
    ["errors of 7 days", () => refreshErrors(env, kept.errors, nowMs)],
    ["stock check", () => refreshStock(env, kept.stock, nowMs)],
  ];
  for (const [what, run] of steps) {
    try {
      await run();
    } catch (e) {
      console.error(`[health-hub] ${what}: ${words(e)}`);
    }
  }
}
