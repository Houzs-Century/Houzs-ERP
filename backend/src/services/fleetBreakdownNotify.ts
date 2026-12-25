// Who hears that a breakdown has grounded a lorry: the transport desk, the
// reporter's direct manager and the people picked on the report. Not the
// reporter, and not the chain above the manager.
import type { Env } from "../types";
import { uplineChainSteps } from "./orgScope";
import { usersOnDeskFor } from "./permissionHolders";

export async function breakdownAudience(env: Env, reporterId: number | null, picked: readonly unknown[]): Promise<number[]> {
  const desk = await usersOnDeskFor(env, "fleet.write");
  const manager = reporterId == null ? [] : (await uplineChainSteps(env, reporterId, 1)).map((s) => s.userId);
  const all = [...desk.userIds, ...manager, ...picked.map(Number)];
  return [...new Set(all.filter((id) => Number.isFinite(id) && id > 0 && id !== reporterId))];
}
