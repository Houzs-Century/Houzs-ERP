import type { DB } from "../db/client";
import { readGpsRows, type ServiceRow } from "../routes/systemHealthServices";
import type { Env } from "../types";
import { usersOnDeskFor } from "./permissionHolders";
import { postPersonalNotice } from "./personalNotice";

export const GPS_ALERT_SOURCE = "gps_alert";
const AGAIN_MS = 24 * 3_600_000;

type Notice = { key: string; title: string; body: string };

/** Pure: the bell notices the GPS rows ask for. A failing Velocity connection is left to its own job (gps-velocity), which rings already. */
export function gpsNotices(rows: ServiceRow[]): Notice[] {
  return rows.flatMap((r) => {
    if (!r.ok || (r.status !== "warning" && r.status !== "critical")) return [];
    if (r.key === "gps_velocity" && r.last_failure_at !== null && !r.lorries) return [];
    const where = "The list is in IT Support (support.houzscentury.com), System health, Houzs ERP, Outside services. You hear about this at most once a day.";
    const body = [`${r.note ?? "It needs a look"}.`, r.last_failure_at && r.last_error ? `Last error: ${r.last_error}.` : "", where].filter(Boolean).join(" ");
    if (r.lorries?.length) return r.lorries.map((plate) => ({ key: r.key, title: `${r.name}: no position from ${plate}`, body }));
    return [{ key: r.key, title: `${r.name} needs a look`, body }];
  });
}

async function toldToday(env: Env, title: string, nowMs: number): Promise<boolean> {
  const row = await env.DB.prepare("SELECT created_at FROM announcements WHERE source = ? AND title = ? ORDER BY created_at DESC LIMIT 1")
    .bind(GPS_ALERT_SOURCE, title).first<{ created_at: string | Date }>();
  return row !== null && nowMs - new Date(row.created_at).getTime() < AGAIN_MS;
}

export async function alertGps(env: Env, db: DB, nowMs: number): Promise<string[]> {
  const told: string[] = [];
  for (const n of gpsNotices(await readGpsRows(db, env, nowMs))) {
    if (await toldToday(env, n.title, nowMs)) continue;
    const { userIds } = await usersOnDeskFor(env, "it.view", { companyId: null });
    await postPersonalNotice(env, { userIds, category: "WARNING", source: GPS_ALERT_SOURCE, title: n.title, body: n.body });
    told.push(n.key);
  }
  return told;
}
