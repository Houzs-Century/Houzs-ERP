import type { Env } from "../types";
import { upgradeCode, upgradeStatus, upgradeStore } from "./system-upgrade";

const HOUR_MS = 60 * 60_000;
const MINUTE_MS = 60_000;
const LOOK_FOR_MS = 24 * HOUR_MS;

const LATEST_HOURS_LATE: Readonly<Record<string, number>> = { "5 16 * * *": 23, "0 2 * * *": 10, "10 2 * * *": 13 };

const missedPrefix = (code: string): string => upgradeStore(code, "missed-timers/");

/**
 * A daily timer came while the system was closed: it is written down and runs after the opening, at most so many hours late.
 * All end on the same day in Malaysia, because their jobs read today's date; the next day's own run covers the rest. 10:00 also
 * writes to people, so not after 8 pm. Every other timer does its missed work on its next ordinary run.
 */
export async function keepMissedTimer(env: Env, cron: string, scheduledTime: number): Promise<void> {
  const code = upgradeCode(env);
  if (!code || !(cron in LATEST_HOURS_LATE)) return;
  try {
    await env.POD_BUCKET.put(missedPrefix(code) + encodeURIComponent(cron), String(scheduledTime));
  } catch (e) {
    console.error(`[system-upgrade] the missed timer ${cron} could not be written down: run it by hand`, e instanceof Error ? e.message : e);
  }
}

/**
 * The missed daily timer that is due now, oldest first, or null. Each is handed out once. One every ten minutes, at a minute no
 * other timer uses, because each fills a whole run. Without a maintenance in the last day the file store is not asked.
 */
export async function takeMissedTimer(env: Env, now: number): Promise<{ cron: string; scheduledTime: number } | null> {
  const code = upgradeCode(env);
  if (!code || Math.floor(now / MINUTE_MS) % 10 !== 7) return null;
  const { window, forcedOpenUntil } = await upgradeStatus(env, code, null, null);
  if (forcedOpenUntil === null && (!window || now - window.changedAt > LOOK_FOR_MS)) return null;
  const prefix = missedPrefix(code);
  const { objects } = await env.POD_BUCKET.list({ prefix });
  const missed = await Promise.all(objects.map(async ({ key }) => {
    const scheduledTime = Number(await (await env.POD_BUCKET.get(key))?.text());
    return { key, cron: decodeURIComponent(key.slice(prefix.length)), scheduledTime };
  }));
  for (const { key, cron, scheduledTime } of missed.sort((a, b) => a.scheduledTime - b.scheduledTime)) {
    await env.POD_BUCKET.delete(key);
    if (now - scheduledTime <= (LATEST_HOURS_LATE[cron] ?? 0) * HOUR_MS) return { cron, scheduledTime };
    console.warn(`[system-upgrade] the missed timer ${cron} is too old to run: its next ordinary run has it`);
  }
  return null;
}
