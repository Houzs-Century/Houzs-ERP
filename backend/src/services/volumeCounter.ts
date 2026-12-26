import type { Env } from "../types";

type Db = Env["DB"];

/** An alarm's running totals, kept beside the AI connector's own counters. It only counts: nothing reads it to refuse. */
export async function addToCounter(db: Db, subject: string, window: "hour" | "day", now: number, weight: number): Promise<number> {
  const iso = new Date(now + 8 * 3600_000).toISOString();
  const bucket = window === "hour" ? `h:${iso.slice(0, 13)}` : `d:${iso.slice(0, 10)}`;
  const expires = new Date(now + (window === "hour" ? 2 : 26) * 3600_000).toISOString();
  const row = await db
    .prepare(
      `INSERT INTO mcp_rate_counters (subject, bucket, n, expires_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (subject, bucket) DO UPDATE SET n = mcp_rate_counters.n + EXCLUDED.n
       RETURNING n`,
    )
    .bind(subject, bucket, weight, expires)
    .first<{ n: number | string }>();
  const n = Number(row?.n);
  if (n === weight) await db.prepare("DELETE FROM mcp_rate_counters WHERE subject = ? AND expires_at < ?").bind(subject, new Date(now).toISOString()).run();
  return n;
}
