import type { Sql } from "postgres";
import { egressCaller } from "../lib/rest-egress";

/** The one UTC day pooler bytes are logged, the same weekday as the REST count; nothing is logged on any other day. */
export const POOLER_BYTES_LOG_DAY = "2026-12-09";

/** True only during POOLER_BYTES_LOG_DAY (UTC). */
export function isPoolerBytesLogDay(now: Date): boolean {
  return now.toISOString().slice(0, 10) === POOLER_BYTES_LOG_DAY;
}

/** The first table a SQL statement reads or writes: "SELECT * FROM mfg_sales_orders s JOIN ..." -> mfg_sales_orders. */
export function sqlTable(text: string): string {
  const m = /\b(?:from|into|update|join)\s+("?[\w.]+"?)/i.exec(text);
  return m ? m[1].replace(/"/g, "") : "-";
}

type Query = PromiseLike<unknown> & { execute?: unknown };

function counted<Q>(q: Q, table: string, caller: string): Q {
  const query = q as Query | null;
  if (typeof query?.then !== "function" || typeof query.execute !== "function") return q;
  const then = query.then;
  let logged = false;
  query.then = function (ok, bad) {
    return then.call(query, (result: unknown) => {
      if (!logged) {
        logged = true;
        try {
          const rows = Array.isArray(result) ? result.length : 0;
          // shortcut: bytes = UTF-8 size of the rows as JSON, near the text wire size; switch to a socket tap only if this misranks.
          const bytes = new TextEncoder().encode(JSON.stringify(result ?? null)).byteLength;
          console.log({ msg: "pooler-bytes", table, caller, rows, bytes });
        } catch (err) {
          console.log({ msg: "pooler-bytes", table, caller, rows: -1, bytes: -1, error: String(err) });
        }
      }
      return ok ? ok(result) : result;
    }, bad);
  } as typeof query.then;
  return q;
}

/**
 * The client with every awaited query counted: on POOLER_BYTES_LOG_DAY only,
 * one structured Workers Logs line `pooler-bytes` per query with its first
 * table, the caller (route or cron, from withEgressCaller), rows and bytes.
 * Covers the env.DB shim, drizzle and direct getSql callers, transactions
 * included. pg_stat_statements has no byte column, so this is the only
 * per-route record of Shared Pooler egress: sum `bytes` by `caller` and
 * `table` in Workers Observability.
 */
export function countPoolerBytes(sql: Sql, now: Date): Sql {
  if (!isPoolerBytesLogDay(now)) return sql;
  const wrap = (inner: Sql): Sql =>
    new Proxy(inner, {
      apply(target, self, args: unknown[]) {
        const strings = args[0] as TemplateStringsArray | undefined;
        const text = Array.isArray(strings) && "raw" in strings ? strings.join("?") : "";
        const q: unknown = Reflect.apply(target, self, args);
        return text ? counted(q, sqlTable(text), egressCaller()) : q;
      },
      get(target, key, receiver) {
        const value: unknown = Reflect.get(target, key, receiver);
        if (key === "unsafe" && typeof value === "function") {
          return (text: string, ...rest: unknown[]) =>
            counted(Reflect.apply(value, target, [text, ...rest]), sqlTable(text), egressCaller());
        }
        if (key === "begin" && typeof value === "function") {
          return (...args: unknown[]) =>
            Reflect.apply(value, target, args.map((a) => (typeof a === "function" ? (tx: Sql) => a(wrap(tx)) : a)));
        }
        return value;
      },
    });
  return wrap(sql);
}
