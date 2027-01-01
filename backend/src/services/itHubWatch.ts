import type { Env } from "../types";
import { hubTarget } from "./itHub";

const LIMIT_MS = 15_000;

type Answer = { checks_running?: unknown; alarms_sent?: unknown };

/** Every 5 minutes, from outside the hub: are its own checks running and can it send its alarms? A failure throws, so the background job alarm tells IT here after 3 in a row. */
export async function watchItHub(env: Env): Promise<{ asked: boolean }> {
  const target = hubTarget(env);
  if (!target) return { asked: false };
  let res: Response;
  try {
    res = await fetch(`${target.base}/api/health/alarms`, { signal: AbortSignal.timeout(LIMIT_MS) });
  } catch {
    throw new Error("IT Support (the IT Hub) does not answer. Nobody is warned about any system until it is back.");
  }
  if (res.ok) {
    await res.body?.cancel();
    return { asked: true };
  }
  const answer = await res.json<Answer>().catch((): Answer => ({}));
  const why = [
    answer.checks_running === false && "its 5-minute checks of the systems have stopped",
    answer.alarms_sent === false && "it cannot send its alarms",
  ].filter(Boolean).join(" and ");
  throw new Error(`IT Support (the IT Hub) needs a look: ${why || `it answered with error ${res.status}`}. Nobody is warned about any system until it is fixed.`);
}
