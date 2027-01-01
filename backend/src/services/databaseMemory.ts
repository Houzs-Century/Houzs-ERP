import type { Env } from "../types";
import { getSql, resolveDatabaseUrl } from "../db/pg";

/** Above this share of swap in use, or below this share of memory left, memory is tight. */
export const SWAP_WARNING_RATIO = 0.7;
export const MEMORY_LEFT_WARNING_RATIO = 0.1;

const METRICS_LIMIT_MS = 5_000;
const SESSIONS_LIMIT_MS = 5_000;
const CLOSE_LIMIT_MS = 2_000;
const KEPT_SECONDS = 4 * 86_400;
const STALE_MS = 15 * 60_000;
const SHAPE_LENGTH = 300;
const LATEST_KEY = "dbmem:latest";
const AT_PREFIX = "dbmem:at:";

export type MemoryReading =
  | {
      ok: true;
      totalBytes: number;
      availableBytes: number;
      swapTotalBytes: number;
      swapUsedBytes: number;
      load1: number | null;
      connections: number | null;
    }
  | { ok: false; error: string };

export interface SessionsReading {
  groups: Array<{ account: string; app: string; state: string; count: number }>;
  longest: { seconds: number; account: string; app: string; shape: string } | null;
}

export interface MemorySample {
  at: string;
  tight: boolean;
  memory: MemoryReading;
  sessions: SessionsReading | null;
}

export type MemoryNow =
  | {
      ok: true;
      at: string;
      verdict: "ok" | "warning";
      leftPercent: number;
      swapUsedPercent: number | null;
      load1: number | null;
      connections: number | null;
    }
  | { ok: false; error: string };

type Measured = Extract<MemoryReading, { ok: true }>;

const leftRatio = (m: Measured) => m.availableBytes / m.totalBytes;
const swapRatio = (m: Measured) => (m.swapTotalBytes > 0 ? m.swapUsedBytes / m.swapTotalBytes : null);

export function memoryVerdict(m: Measured): "ok" | "warning" {
  return leftRatio(m) < MEMORY_LEFT_WARNING_RATIO || (swapRatio(m) ?? 0) > SWAP_WARNING_RATIO ? "warning" : "ok";
}

function seriesOf(text: string, name: string): number[] {
  const lines = [...text.matchAll(new RegExp(`^${name}(\\{[^}]*\\})?[ \\t]+(\\S+)`, "gm"))];
  const ofDatabase = lines.filter((l) => l[0].includes('service_type="db"'));
  return (ofDatabase.length ? ofDatabase : lines).map((l) => Number(l[2])).filter(Number.isFinite);
}

/** Pure: Supabase's metrics text (Prometheus format). A missing memory figure is "not measured", never zero. */
export function parseMemory(text: string): MemoryReading {
  const first = (name: string) => seriesOf(text, name).at(0) ?? null;
  const total = first("node_memory_MemTotal_bytes");
  const available = first("node_memory_MemAvailable_bytes");
  const swapTotal = first("node_memory_SwapTotal_bytes");
  const swapFree = first("node_memory_SwapFree_bytes");
  if (!total || available === null || swapTotal === null || swapFree === null) {
    return { ok: false, error: "Supabase answered without the memory figures" };
  }
  const backends = seriesOf(text, "pg_stat_database_num_backends");
  return {
    ok: true,
    totalBytes: total,
    availableBytes: available,
    swapTotalBytes: swapTotal,
    swapUsedBytes: swapTotal - swapFree,
    load1: first("node_load1"),
    connections: backends.length ? backends.reduce((a, n) => a + n, 0) : null,
  };
}

async function readMemory(env: Env): Promise<MemoryReading> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return { ok: false, error: "The Supabase address or key is not set" };
  try {
    const res = await fetch(`${env.SUPABASE_URL.replace(/\/+$/, "")}/customer/v1/privileged/metrics`, {
      headers: { Authorization: `Basic ${btoa(`service_role:${env.SUPABASE_SERVICE_ROLE_KEY}`)}` },
      redirect: "manual",
      signal: AbortSignal.timeout(METRICS_LIMIT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return { ok: false, error: `Supabase refused to give the memory figures (HTTP ${res.status})` };
    }
    return parseMemory(await res.text());
  } catch {
    return { ok: false, error: `Supabase gave no memory figures within ${METRICS_LIMIT_MS / 1000} s` };
  }
}

const SKIPPED_OR_VALUE = new RegExp(
  [
    String.raw`(?<comment>--[^\n]*|/\*[\s\S]*?(?:\*/|$))`,
    String.raw`(?<name>"(?:[^"]|"")*(?:"|$)|\$\d+)`,
    String.raw`\b[eE]'(?:\\[\s\S]|''|[^'\\])*(?:'|\\?$)`,
    String.raw`'(?:''|[^'])*(?:'|$)`,
    String.raw`(?<tag>\$(?:[A-Za-z_]\w*)?\$)[\s\S]*?(?:\k<tag>|$)`,
    String.raw`\b\d[\w.]*`,
  ].join("|"),
  "g",
);

/** Pure: a statement with every value taken out, so no customer, amount or document number is kept. */
export function statementShape(query: string): string {
  return query
    .replace(SKIPPED_OR_VALUE, (whole, ...rest) => {
      const { comment, name } = rest.at(-1) as { comment?: string; name?: string };
      if (comment !== undefined) return " ";
      return name ?? "?";
    })
    .replace(/\s+/g, " ")
    .replace(/(\?|\$\d+)(?: ?, ?(?:\?|\$\d+))+/g, "$1, ...")
    .trim()
    .slice(0, SHAPE_LENGTH);
}

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  const limit = AbortSignal.timeout(ms);
  return Promise.race([
    work,
    new Promise<never>((_, reject) => limit.addEventListener("abort", () => reject(new Error(`no answer in ${ms} ms`)))),
  ]);
}

async function readSessions(env: Env): Promise<SessionsReading | null> {
  let sql: ReturnType<typeof getSql> | null = null;
  try {
    sql = getSql(resolveDatabaseUrl(env));
    const asked = sql.begin(async (tx) => {
      await tx`SET LOCAL statement_timeout = '3s'`;
      return tx<Array<{ groups: string; longest: string | null }>>`
        WITH s AS (
          SELECT coalesce(usename::text, 'unknown') AS account,
                 left(coalesce(nullif(application_name, ''), 'not named'), 40) AS app,
                 coalesce(state, 'unknown') AS state, query, query_start
            FROM pg_stat_activity
           WHERE pid <> pg_backend_pid() AND datid IS NOT NULL
             AND (backend_type = 'client backend' OR backend_type IS NULL)
        )
        SELECT (SELECT coalesce(json_agg(g), '[]'::json)::text FROM (
                 SELECT account, app, state, count(*)::int AS count FROM s
                  GROUP BY account, app, state ORDER BY 4 DESC, 1, 2, 3 LIMIT 12
               ) g) AS groups,
               (SELECT row_to_json(l)::text FROM (
                 SELECT extract(epoch FROM clock_timestamp() - query_start)::float8 AS seconds,
                        account, app, left(query, 2000) AS query
                   FROM s WHERE state = 'active' AND query_start IS NOT NULL
                  ORDER BY query_start LIMIT 1
               ) l) AS longest`;
    });
    const [row] = await within(asked, SESSIONS_LIMIT_MS);
    const longest = row!.longest ? (JSON.parse(row!.longest) as { seconds: number; account: string; app: string; query: string }) : null;
    return {
      groups: JSON.parse(row!.groups) as SessionsReading["groups"],
      longest: longest && {
        seconds: Math.round(longest.seconds),
        account: longest.account,
        app: longest.app,
        shape: statementShape(longest.query),
      },
    };
  } catch {
    console.error("[database-memory] the open connections could not be read");
    return null;
  } finally {
    if (sql) await within(sql.end({ timeout: 1 }), CLOSE_LIMIT_MS).catch(() => console.error("[database-memory] the connection did not close in time"));
  }
}

const readLatest = (env: Env) => env.SESSION_CACHE?.get<MemorySample>(LATEST_KEY, "json") ?? null;

/** Called every minute. Records every five minutes, and every minute while memory is tight. Kept in KV and not in the
 *  database, so the record survives the freeze it is there to explain. */
export async function recordDatabaseMemory(env: Env, nowMs: number): Promise<boolean> {
  const kv = env.SESSION_CACHE;
  if (!kv) return false;
  const latest = await readLatest(env);
  const fiveMinuteMark = new Date(nowMs).getUTCMinutes() % 5 === 2;
  if (!fiveMinuteMark && !latest?.tight) return false;

  const askSessions = fiveMinuteMark || latest?.sessions !== null;
  const [memory, sessions] = await Promise.all([readMemory(env), askSessions ? readSessions(env) : null]);
  const at = new Date(nowMs).toISOString();
  const tight = memory.ok ? memoryVerdict(memory) === "warning" : latest?.tight === true;
  const sample = JSON.stringify({ at, tight, memory, sessions } satisfies MemorySample);
  await Promise.all([
    kv.put(`${AT_PREFIX}${at.slice(0, 16)}`, sample, { expirationTtl: KEPT_SECONDS }),
    kv.put(LATEST_KEY, sample, { expirationTtl: KEPT_SECONDS }),
  ]);
  return true;
}

/** Pure: what the card and the IT Hub say. No recent figure is "not measured", never a pass. */
export function memoryNow(sample: MemorySample | null, nowMs: number): MemoryNow {
  if (!sample) return { ok: false, error: "Nothing has been recorded yet" };
  if (nowMs - Date.parse(sample.at) > STALE_MS) return { ok: false, error: "Nothing has been recorded in the last 15 minutes" };
  const m = sample.memory;
  if (!m.ok) return { ok: false, error: m.error };
  const swap = swapRatio(m);
  return {
    ok: true,
    at: sample.at,
    verdict: memoryVerdict(m),
    leftPercent: Math.floor(leftRatio(m) * 100),
    swapUsedPercent: swap === null ? null : Math.ceil(swap * 100),
    load1: m.load1,
    connections: m.connections,
  };
}

export async function readMemoryNow(env: Env, nowMs: number): Promise<MemoryNow> {
  return memoryNow(await readLatest(env), nowMs);
}

/** Every record of one hour, oldest first. `hour` is UTC, "2026-12-28T04". */
export async function readMemoryHour(env: Env, hour: string): Promise<MemorySample[]> {
  const kv = env.SESSION_CACHE;
  if (!kv) return [];
  const { keys } = await kv.list({ prefix: `${AT_PREFIX}${hour}:` });
  const samples = await Promise.all(keys.map((k) => kv.get<MemorySample>(k.name, "json")));
  return samples.filter((s) => s !== null);
}
