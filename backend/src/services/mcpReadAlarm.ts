import type { Env } from "../types";
import { MCP_ADMIN_PERMISSION } from "./mcp-store";
import { usersOnDeskFor } from "./permissionHolders";
import { postPersonalNotice } from "./personalNotice";
import { addToCounter } from "./volumeCounter";

/* How much one person's AI apps read before the people who manage the connector are told. An alarm only:
   nothing here refuses, slows or shortens an answer. */
export const READ_ALARM = { hour: { chars: 3_000_000, files: 60 }, day: { chars: 10_000_000, files: 200 } } as const;

export type ReadSoFar = { chars: number; files: number };

export function sizeOf(content: readonly { type: string; text?: string }[]): ReadSoFar {
  let chars = 0;
  let files = 0;
  for (const c of content) {
    if (c.type === "text") chars += (c.text ?? "").length;
    else files += 1;
  }
  return { chars, files };
}

export async function checkReadAlarm(env: Env, who: { id: number; name?: string | null }, size: ReadSoFar, now = Date.now()): Promise<void> {
  try {
    const total = async (window: "hour" | "day"): Promise<ReadSoFar> => ({
      chars: size.chars ? await addToCounter(env.DB, `ai-read-chars-${window}:${who.id}`, window, now, size.chars) : 0,
      files: size.files ? await addToCounter(env.DB, `ai-read-files-${window}:${who.id}`, window, now, size.files) : 0,
    });
    const hour = await total("hour");
    const day = await total("day");
    const over = (r: ReadSoFar, m: ReadSoFar) => r.chars >= m.chars || r.files >= m.files;
    const window = over(hour, READ_ALARM.hour) ? "hour" : over(day, READ_ALARM.day) ? "day" : null;
    if (!window) return;
    if ((await addToCounter(env.DB, `ai-read-told:${who.id}`, "day", now, 1)) !== 1) return;
    const { userIds } = await usersOnDeskFor(env, MCP_ADMIN_PERMISSION);
    const seen = window === "hour" ? hour : day;
    const name = who.name || `User ${who.id}`;
    await postPersonalNotice(env, {
      userIds,
      category: "WARNING",
      title: `Unusually heavy AI reading: ${name}`,
      body: `An AI app signed in as ${name} read about ${(seen.chars / 1_000_000).toFixed(1)} million characters and ${seen.files} file(s) in the last ${window === "hour" ? "hour" : "day"}. Nothing was stopped. If this was not expected, open System > AI Connector to see what was read and to disconnect it.`,
      source: "ai_connector",
      expiresDays: 14,
    });
  } catch (e) {
    console.warn("[mcp] reading alarm failed:", e instanceof Error ? e.message : String(e));
  }
}
