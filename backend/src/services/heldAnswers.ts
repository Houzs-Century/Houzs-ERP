import type { Env } from "../types";
import { applyChatCallback } from "../routes/chatCallback";
import { NEWER_ANSWER } from "../lib/chat-answer-landed";
import { parseCallbackRefs } from "../lib/chat-request-patch";
import { doorOf } from "../lib/kept-calls";
import { applyKeptCall, type SendInside } from "./heldCalls";
import { putBackHeld, type PutBackResult } from "../lib/system-upgrade-held";
import { SAVE_ASKS_AFTER_MS, upgradeCode, upgradeStatus } from "../lib/system-upgrade";

type Landed = { so_request: { written: boolean; reason?: string } };

export const NEWER_ANSWER_WORDS = "The customer answered again later. The newer answer was kept.";

/** The document numbers one customer answer is about. */
export function answerRefs(body: unknown): string[] {
  const said = (body ?? {}) as { ref?: unknown; refs?: unknown };
  return parseCallbackRefs(typeof said.ref === "string" ? said.ref : "", said.refs);
}

/** Reads the real result of one customer answer, not only its status code. */
export function answerFinished(said: { status: number; body: Record<string, unknown> }): PutBackResult {
  const { status, body } = said;
  if (body.error === "unknown_ref") return { finished: false, why: "The order was not found.", retry: true };
  if (status >= 500 || body.ok !== true) {
    return status < 500 && status !== 200
      ? { finished: false, why: "The system could not understand this answer.", retry: false }
      : { finished: false, why: "The system could not save it.", retry: true };
  }
  const missed = ((body.results ?? []) as Landed[]).map((r) => r.so_request).filter((r) => !r.written && r.reason !== "nothing_to_write");
  if (missed.some((r) => r.reason !== NEWER_ANSWER)) return { finished: false, why: "The order was not updated.", retry: true };
  if (((body.unknown ?? []) as string[]).length > 0) return { finished: false, why: "One of the orders was not found.", retry: true };
  if (missed.length > 0) return { finished: false, why: NEWER_ANSWER_WORDS, retry: false };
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
export async function putBackHeldAnswers(env: Env, send: SendInside): Promise<{ finished: number; waiting: number; failed: number }> {
  const code = upgradeCode(env);
  if (!code) return { finished: 0, waiting: 0, failed: 0 };
  const ready = async () => (await upgradeStatus(env, code, null, SAVE_ASKS_AFTER_MS)).phase === "open" && databaseAnswers(env);
  return putBackHeld(env, code, ready, {
    refsOf: answerRefs,
    apply: async (body, at) => answerFinished(await applyChatCallback(env, body, at)),
    calls: {
      refsOf: (call) => doorOf(call).refs(call),
      repeatable: (call) => doorOf(call).repeatable,
      apply: (call, item) => applyKeptCall(env, code, send, call, item),
    },
  });
}
