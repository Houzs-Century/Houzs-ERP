import type { Env } from "../types";
import { todayMyt } from "../scm/lib/my-time";
import { fmtDate } from "../scm/shared/format";
import { postPersonalNotice } from "./personalNotice";
import { usersOnDeskFor } from "./permissionHolders";
import { scrubError } from "./serviceHealth";

const RETENTION_DAYS = 90;

/** SQL: a client_errors row that is a crashed screen. The table also holds slow and failed requests, far more of them. */
export const IS_SCREEN_CRASH = "(message LIKE '[route-crash]%' OR message LIKE '[stale-chunk-persisted]%')";

/**
 * Daily: one in-app notice to the IT desk when the last 24 hours had screen
 * crashes (count and the three worst screens), then the retention sweep.
 */
export async function runClientErrorDigest(
  env: Env,
): Promise<{ told: number; occurrences: number; purged: number }> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const res = await env.DB.prepare(
    `SELECT route, SUM(count) AS n, max(message) AS message
       FROM client_errors
      WHERE last_seen_at >= ? AND ${IS_SCREEN_CRASH}
      GROUP BY route
      ORDER BY n DESC`,
  )
    .bind(cutoff)
    .all<{ route: string | null; n: number | string; message: string }>();
  const screens = (res.results ?? []).map((r) => ({ route: r.route || "unknown screen", n: Number(r.n), message: r.message }));

  let purged = 0;
  try {
    const keep = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const del = await env.DB.prepare(`DELETE FROM client_errors WHERE last_seen_at < ?`)
      .bind(keep)
      .run();
    purged = Number(del?.meta?.changes ?? 0);
  } catch (e) {
    console.error("[client-errors] retention sweep failed", e);
  }

  const occurrences = screens.reduce((sum, r) => sum + r.n, 0);
  if (occurrences === 0) return { told: 0, occurrences, purged };

  const day = todayMyt();
  const already = await env.DB.prepare(
    `SELECT id FROM announcements WHERE source = 'screen_crashes' AND created_at >= ? LIMIT 1`,
  )
    .bind(new Date(`${day}T00:00:00+08:00`).toISOString())
    .first<{ id: string }>();
  const { userIds } = already ? { userIds: [] } : await usersOnDeskFor(env, "it.view");
  if (userIds.length === 0) return { told: 0, occurrences, purged };

  const worst = screens.slice(0, 3).map((r) => `${r.route} (${r.n} time(s)): ${(scrubError(r.message.replace(/^\[[^\]]*\]\s*/, "")) ?? "").slice(0, 160)}`).join("; ");
  await postPersonalNotice(env, {
    userIds,
    category: "WARNING",
    title: `Screen crashes, ${fmtDate(day)}`,
    body: `${occurrences} screen crash(es) in the last 24 hours. Most on: ${worst}. The whole list is in IT Support (support.houzscentury.com), System health, Houzs ERP, Errors staff met.`,
    source: "screen_crashes",
  });
  return { told: userIds.length, occurrences, purged };
}
