import { sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { normalizePlate } from "../scm/lib/plate-normalize";
import type { Env } from "../types";
import { scrubError } from "./serviceHealth";
import type { WorkingDay } from "./workingDay";

export type GpsVendor = "velocity" | "itrack";
type Kv = Pick<Env, "SESSION_CACHE">;

const MIN = 60_000;
const HOUR = 60 * MIN;
export const GPS_QUIET_HOURS = 4;
export const GPS_FAILING_MIN = 15;
export const GPS_FAILING_LONG_MIN = 60;
const WRITE_AGAIN_MS = 4 * MIN;
const STREAK_GAP_MS = 12 * MIN;
const GONE_MS = HOUR;
const FORGET_MS = 14 * 24 * HOUR;

const failureKey = (vendor: GpsVendor) => `gps:failing:${vendor}`;
const trackersKey = (vendor: GpsVendor) => `gps:trackers:${vendor}`;

/** The run of failed calls that is still going on. `last` is refreshed every few minutes, not at every call. */
export type GpsFailure = { since: string; last: string; refusals: number; error: string };

const REFUSED: Record<GpsVendor, RegExp> = {
  velocity: /oauth2\/refresh\/ -> 400\b|-> 40[13]\b/,
  itrack: /\/api\/authorization -> (code (20001|10016|10007)|HTTP 40[13])\b/,
};

/** Pure: what to keep after a failed call, or null when the kept note still says it. */
export function nextFailure(vendor: GpsVendor, before: GpsFailure | null, error: string, nowMs: number): GpsFailure | null {
  const at = new Date(nowMs).toISOString();
  const isRefused = REFUSED[vendor].test(error);
  if (!before || nowMs - Date.parse(before.last) > STREAK_GAP_MS) return { since: at, last: at, refusals: isRefused ? 1 : 0, error };
  const refusals = isRefused ? Math.min(before.refusals + 1, 2) : 0;
  if (refusals === before.refusals && nowMs - Date.parse(before.last) < WRITE_AGAIN_MS) return null;
  return { since: before.since, last: at, refusals, error };
}

function plainReason(error: string): string {
  const answered = /-> (?:HTTP )?(\d{3})$/.exec(error)?.[1];
  if (answered?.startsWith("5")) return `the provider's server has a fault (${answered})`;
  if (/-> (code |HTTP )?\S+$/.test(error)) return "the provider refuses the request";
  if (/timeout|timed out|aborted|network|fetch failed/i.test(error)) return "the provider does not answer";
  return "the last error says why";
}

/** Pure: what the kept failures mean now, or null while there is nothing to say. One failed call is never a warning. */
export function failureVerdict(vendor: GpsVendor, kept: GpsFailure | null, nowMs: number): { status: "ok" | "warning" | "critical"; note: string | null } | null {
  if (!kept || nowMs - Date.parse(kept.last) > STREAK_GAP_MS) return null;
  const minutes = Math.round((Date.parse(kept.last) - Date.parse(kept.since)) / MIN);
  const refused = kept.refusals >= 2;
  if (!refused && minutes < GPS_FAILING_MIN) return { status: "ok", note: null };
  const long = minutes < 120 ? `${minutes} minutes` : `${Math.floor(minutes / 60)} hours`;
  return {
    status: minutes >= GPS_FAILING_LONG_MIN ? "critical" : "warning",
    note: refused
      ? `Sign-in refused, renew the ${vendor === "itrack" ? "password" : "key"}. No positions come in`
      : `No positions could be read for ${long}: ${plainReason(kept.error)}`,
  };
}

export async function readGpsFailure(env: Kv, vendor: GpsVendor): Promise<GpsFailure | null> {
  return env.SESSION_CACHE ? env.SESSION_CACHE.get<GpsFailure>(failureKey(vendor), "json") : null;
}

/** Runs one GPS poll and keeps how long it has been failing. The poll's own result or error passes through unchanged. */
export async function watchGps<T extends { skipped?: true }>(env: Kv, vendor: GpsVendor, nowMs: number, poll: () => Promise<T>): Promise<T> {
  const note = async (error: string | null) => {
    try {
      const before = await readGpsFailure(env, vendor);
      if (error === null) {
        if (before) await env.SESSION_CACHE?.delete(failureKey(vendor));
        return;
      }
      const next = nextFailure(vendor, before, scrubError(error) ?? "unknown error", nowMs);
      if (next) await env.SESSION_CACHE?.put(failureKey(vendor), JSON.stringify(next), { expirationTtl: 86_400 });
    } catch (e) {
      console.error(`[gps-${vendor}] the connection note could not be kept:`, e instanceof Error ? e.message : e);
    }
  };
  try {
    const result = await poll();
    if (!result.skipped) await note(null);
    return result;
  } catch (e) {
    await note(e instanceof Error ? e.message : String(e));
    throw e;
  }
}

type TrackerState = "ok" | "offline" | "ended" | "missing";
export type SeenTracker = { plate: string; state: Exclude<TrackerState, "missing"> };
export type Tracker = { state: TrackerState; since: string };
export type Trackers = Partial<Record<string, Tracker>>;

const BEST_FIRST: TrackerState[] = ["ok", "offline", "ended", "missing"];

/** Pure: the kept trackers after one good answer, or null when nothing changed. A tracker gone for 14 days is forgotten. */
export function nextTrackers(before: Trackers | null, seen: SeenTracker[], nowMs: number): Trackers | null {
  const at = new Date(nowMs).toISOString();
  const states = new Map<string, TrackerState>(Object.keys(before ?? {}).map((plate) => [plate, "missing"]));
  for (const s of seen) {
    const other = states.get(s.plate);
    if (!other || BEST_FIRST.indexOf(s.state) < BEST_FIRST.indexOf(other)) states.set(s.plate, s.state);
  }
  let changed = false;
  const next: Trackers = {};
  for (const [plate, state] of states) {
    const was = before?.[plate];
    if (was?.state === state) {
      if (state === "missing" && nowMs - Date.parse(was.since) > FORGET_MS) changed = true;
      else next[plate] = was;
    } else {
      next[plate] = { state, since: at };
      changed = true;
    }
  }
  return changed ? next : null;
}

/** Called by each poll with the trackers in the provider's answer. Writes only when one comes, goes or changes state. */
export async function keepTrackers(env: Kv, vendor: GpsVendor, seen: SeenTracker[], nowMs: number): Promise<void> {
  try {
    const next = nextTrackers(await readTrackers(env, vendor), seen, nowMs);
    if (next) await env.SESSION_CACHE?.put(trackersKey(vendor), JSON.stringify(next));
  } catch (e) {
    console.error(`[gps-${vendor}] the tracker list could not be kept:`, e instanceof Error ? e.message : e);
  }
}

async function readTrackers(env: Kv, vendor: GpsVendor): Promise<Trackers | null> {
  return env.SESSION_CACHE ? env.SESSION_CACHE.get<Trackers>(trackersKey(vendor), "json") : null;
}

/** Own lorries in use, and whether another provider's tracker shows the lorry driving after this provider's last position of today. */
export function ownLorriesQuery(vendor: GpsVendor, dayStartMs: number) {
  const itrack = sql`p.device_id LIKE 'itrack:%'`;
  const mine = vendor === "itrack" ? itrack : sql`NOT (${itrack})`;
  return sql`
    -- company-scope: unified fleet, one shared fleet across all companies; only the plate and one yes or no leave here
    WITH day AS (
      SELECT p.lorry_id, p.recorded_at, p.speed_kmh, (${mine}) AS mine,
             max(p.recorded_at) FILTER (WHERE ${mine}) OVER (PARTITION BY p.lorry_id) AS last_mine
        FROM scm.lorry_positions p WHERE p.recorded_at >= ${new Date(dayStartMs).toISOString()}::timestamptz
    ), driving AS (
      SELECT lorry_id FROM day
       WHERE NOT mine AND speed_kmh >= 10 AND recorded_at > coalesce(last_mine, '-infinity')
       GROUP BY lorry_id HAVING count(*) >= 5 AND max(recorded_at) - min(recorded_at) >= interval '30 minutes'
    )
    SELECT l.plate, (d.lorry_id IS NOT NULL) AS drives_without
      FROM scm.lorries l LEFT JOIN driving d ON d.lorry_id = l.id
     WHERE l.is_internal AND l.active`;
}

export type OwnLorry = { plate: string; drives_without: boolean };

/** Pure: the own lorries whose tracker is proven silent. An unchanged position alone proves nothing: a parked lorry looks the same. */
export function silentLorries(trackers: Trackers, own: OwnLorry[], day: WorkingDay, nowMs: number): Array<{ plate: string; why: string }> {
  const out: Array<{ plate: string; why: string }> = [];
  for (const lorry of own) {
    const tracker = trackers[normalizePlate(lorry.plate)];
    if (!tracker) continue;
    const since = Date.parse(tracker.since);
    const gone = nowMs - since >= GONE_MS;
    const offlineLong = nowMs - Math.max(since, day.openMs) >= GPS_QUIET_HOURS * HOUR;
    if (tracker.state === "missing" && gone) out.push({ plate: lorry.plate, why: "the provider no longer lists its tracker" });
    else if (tracker.state === "ended" && gone) out.push({ plate: lorry.plate, why: "the provider has stopped its tracker (expired or blocked)" });
    else if (tracker.state === "offline" && offlineLong) out.push({ plate: lorry.plate, why: "the provider says its tracker is offline" });
    else if (lorry.drives_without) out.push({ plate: lorry.plate, why: "it is driving, but this tracker stands still" });
  }
  return out;
}

export async function readSilentLorries(db: DB, env: Kv, vendor: GpsVendor, day: WorkingDay, nowMs: number): Promise<Array<{ plate: string; why: string }>> {
  if (!day.working || nowMs < day.openMs || nowMs > day.closeMs) return [];
  const trackers = await readTrackers(env, vendor);
  if (!trackers || !Object.keys(trackers).length) return [];
  const own = [...await db.execute<OwnLorry>(ownLorriesQuery(vendor, day.openMs - 9 * HOUR))];
  return silentLorries(trackers, own, day, nowMs);
}
