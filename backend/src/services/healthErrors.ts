import { sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { IS_SCREEN_CRASH } from "./clientErrors";
import type { DetailSection } from "./healthDetails";
import { listedReason } from "./healthMeasures";

const ROWS_MAX = 100;
const WEEK_STALE_MS = 3 * 3_600_000;
const DAY_MS = 86_400_000;

type ErrorRow = { hash: string; kind: string; place: string; message: string; count: number; people: number; last_at: string; crash: boolean };
export type ErrorList = { at: string; total: number; rows: ErrorRow[] };

export function hidePersonal(text: string | null): string {
  return (listedReason(text) ?? "")
    .replace(/\/(?!v\d+\b)[^\s/?"']*\d[^\s/?"']*/g, "/:id")
    .replace(/(?<![\w-])\+?\d(?:[ -]?\d){8,}(?![\w-])/g, "[number]");
}

export function errorKind(message: string, crash: boolean): string {
  if (crash) return "Page stopped";
  return /^\[[^\]]*\] (GET|POST|PUT|PATCH|DELETE) /.test(message) ? "Request failed" : "Error on the page";
}

/** One day is light and read with each report; seven days read about 90 times as long, so once an hour (`healthKept.ts`). */
export async function readErrorList(db: DB, days: 1 | 7, nowMs: number): Promise<ErrorList> {
  const found = [...await db.execute<{ hash: string; message: string; route: string; n: number; people: number; last_at: string; crash: boolean; build: string | null; total: number }>(sql`
    -- company-scope: IT health list across companies: page address, message and counts, no name
    WITH g AS (
      SELECT dedup_hash AS hash, max(message) AS message, max(route) AS route, sum(count)::int AS n, count(DISTINCT user_id)::int AS people,
             max(last_seen_at) AS last_at, bool_or(${sql.raw(IS_SCREEN_CRASH)}) AS crash,
             (array_agg(build_id ORDER BY last_seen_at DESC))[1] AS build
        FROM public.client_errors WHERE last_seen_at >= ${new Date(nowMs - days * DAY_MS).toISOString()} AND message NOT LIKE '[slow %' GROUP BY dedup_hash
    )
    SELECT hash, left(message, 300) AS message, route, n, people, last_at, crash, build, count(*) OVER ()::int AS total
      FROM g ORDER BY crash DESC, n DESC LIMIT ${ROWS_MAX}`)];
  return {
    at: new Date(nowMs).toISOString(),
    total: found[0]?.total ?? 0,
    rows: found.map((r) => ({
      hash: r.hash,
      kind: errorKind(r.message, r.crash),
      place: `${hidePersonal(r.route) || "unknown page"}${r.build ? ` (version ${r.build.slice(0, 7)})` : ""}`,
      message: hidePersonal(r.message.replace(/^\[([^\]]*)\]\s*/, r.crash ? "" : "$1: ")),
      count: r.n,
      people: r.people,
      last_at: r.last_at,
      crash: r.crash,
    })),
  };
}

/** The last 24 hours first, as read now, then what else the kept list of 7 days holds. */
export function errorsSection(day: ErrorList, week: ErrorList | null, status: DetailSection["status"], nowMs: number): DetailSection {
  const kept = week && nowMs - Date.parse(week.at) <= WEEK_STALE_MS ? week : null;
  const keptByHash = new Map((kept?.rows ?? []).map((r) => [r.hash, r]));
  const todays = new Set(day.rows.map((r) => r.hash));
  const all = [
    ...day.rows.map((r) => ({ ...r, count: Math.max(r.count, keptByHash.get(r.hash)?.count ?? 0), people: Math.max(r.people, keptByHash.get(r.hash)?.people ?? 0) })),
    ...(kept?.rows ?? []).filter((r) => !todays.has(r.hash)),
  ];
  const total = Math.max(kept?.total ?? 0, day.total, all.length);
  const kinds = (n: number) => `${n} ${n === 1 ? "kind of error" : "kinds of error"}`;
  const summary = !kept ? `${day.total ? kinds(day.total) : "No error"} in 24 hours. The 7 days are not read yet`
    : total ? `${kinds(total)} in 7 days, ${day.total} of them in the last 24 hours` : "No error in 7 days";
  return { status, summary, read_at: day.at, total, rows: all.slice(0, ROWS_MAX).map(({ hash: _hash, crash: _crash, ...row }) => row) };
}
