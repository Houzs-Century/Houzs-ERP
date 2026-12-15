import { describe, it, expect, vi } from "vitest";
import type { Env } from "../types";
import { sendCompletionSurvey } from "./assrCompletionSurvey";
import { MCP_SESSION_ORIGIN } from "./audit-session";

describe("completion survey (re-review 2026-12-15)", () => {
  const envWith = () => {
    const first = vi.fn(async () => null);
    const prepare = vi.fn(() => ({ bind: () => ({ first }) }));
    return { env: { DB: { prepare } } as unknown as Env, prepare };
  };

  it("is never sent for a write through the AI connector, the Approve click included", async () => {
    const { env, prepare } = envWith();
    await sendCompletionSurvey(env, 31, MCP_SESSION_ORIGIN);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("still looks the case up for an ordinary login", async () => {
    const { env, prepare } = envWith();
    await sendCompletionSurvey(env, 31, undefined);
    expect(prepare).toHaveBeenCalledTimes(1);
  });
});
