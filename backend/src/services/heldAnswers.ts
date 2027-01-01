import type { Env } from "../types";
import { applyChatCallback } from "../routes/chatCallback";
import { putBackHeld, type PutBack } from "../lib/system-upgrade-held";
import { upgradeCode, upgradeStatus } from "../lib/system-upgrade";

type Landed = { docNo: string; so_request: { written: boolean; reason?: string } };

/** Reads the real result of one customer answer, not only its status code. */
export function answerFinished(said: { status: number; body: Record<string, unknown> }): Awaited<ReturnType<PutBack>> {
  const { status, body } = said;
  if (status !== 200 || body.ok !== true) {
    return { finished: false, why: `The ERP refused it (${String(body.error ?? status)}).` };
  }
  const missed = ((body.results ?? []) as Landed[]).filter((r) => !r.so_request.written && r.so_request.reason !== "nothing_to_write");
  if (missed.length > 0) return { finished: false, why: `The order was not updated: ${missed.map((r) => r.docNo).join(", ")}.` };
  const unknown = (body.unknown ?? []) as string[];
  if (unknown.length > 0) return { finished: false, why: `Order not found: ${unknown.join(", ")}.` };
  return { finished: true };
}

async function databaseAnswers(env: Env): Promise<boolean> {
  try {
    await env.DB.prepare("SELECT 1 AS ok").first();
    return true;
  } catch {
    return false;
  }
}

/** Runs after reopening: nothing is touched while the system is closing or closed, or the database does not answer. */
export async function putBackHeldAnswers(env: Env): Promise<{ finished: number; failed: number }> {
  const code = upgradeCode(env);
  if (!code) return { finished: 0, failed: 0 };
  const ready = async () => (await upgradeStatus(env, code, null, true)).phase === "open" && databaseAnswers(env);
  return putBackHeld(env, code, ready, async (body) => answerFinished(await applyChatCallback(env, body, "check")));
}
