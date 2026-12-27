import type { Handler } from "hono";
import type { Env } from "../types";
import { getSql, resolveDatabaseUrl } from "../db/pg";
import { getSupabaseService } from "../db/supabase";
import { afterResponse } from "../lib/after-response";

export const HEALTH_DB_TIMEOUT_MS = 8000;

/**
 * Public `GET /health/db`: one real question on both ways the screens read, Postgres over
 * Hyperdrive and Supabase REST. The reply carries `ok` and `db_ms` only. `now()` because
 * Hyperdrive answers a repeated plain SELECT from its own store.
 */
export const healthDb: Handler<{ Bindings: Env }> = async (c) => {
  const started = Date.now();
  const abort = new AbortController();
  let sql: ReturnType<typeof getSql> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ok = false;
  const askPostgres = async () => {
    sql = getSql(resolveDatabaseUrl(c.env));
    await sql`select now()`;
  };
  const askRest = async () => {
    const { error } = await getSupabaseService(c.env).from("warehouses").select("id").limit(1).abortSignal(abort.signal);
    if (error) throw new Error(`rest: ${error.message}`);
  };
  try {
    await Promise.race([
      Promise.all([askPostgres(), askRest()]),
      new Promise<never>((_, reject) => {
        // eslint-disable-next-line houzs/no-imperative-timers -- the deadline itself: a stuck connection never settles on its own
        timer = setTimeout(() => {
          abort.abort();
          reject(new Error(`no answer in ${HEALTH_DB_TIMEOUT_MS} ms`));
        }, HEALTH_DB_TIMEOUT_MS);
      }),
    ]);
    ok = true;
  } catch (e) {
    console.error("[health-db] failed:", e);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  const opened = sql as ReturnType<typeof getSql> | null;
  if (opened) void afterResponse("health-db close", () => opened.end({ timeout: 1 }));
  c.header("Cache-Control", "no-store");
  return c.json({ ok, db_ms: Date.now() - started }, ok ? 200 : 503);
};
