import type { Env } from "../types";
import { usersOnDeskFor } from "./permissionHolders";
import { postPersonalNotice } from "./personalNotice";
import { addToCounter } from "./volumeCounter";

/* An alarm, never a limit: one person sending far more email than usual is said once a day to the people who
   manage the Mail Center. */
export const SEND_ALARM = { hour: 30, day: 100 } as const;

export async function noteMailSent(env: Env, who: { id?: number; name?: string | null } | undefined, now = Date.now()): Promise<void> {
  const userId = Number(who?.id);
  if (!Number.isFinite(userId) || userId <= 0) return;
  try {
    const hour = await addToCounter(env.DB, `mail-sent-hour:${userId}`, "hour", now, 1);
    const day = await addToCounter(env.DB, `mail-sent-day:${userId}`, "day", now, 1);
    const window = hour >= SEND_ALARM.hour ? "hour" : day >= SEND_ALARM.day ? "day" : null;
    if (!window) return;
    if ((await addToCounter(env.DB, `mail-sent-told:${userId}`, "day", now, 1)) !== 1) return;
    const { userIds } = await usersOnDeskFor(env, "mail_center.manage");
    const name = who?.name || `User ${userId}`;
    await postPersonalNotice(env, {
      userIds,
      category: "WARNING",
      title: `Unusual number of emails sent: ${name}`,
      body: `${name} has sent ${window === "hour" ? `${hour} emails in the last hour` : `${day} emails today`} from the Mail Center. Nothing was stopped. If this was not expected, check the sent mail and the account.`,
      source: "mail_center",
      expiresDays: 14,
    });
  } catch (e) {
    console.warn("[mail] send alarm failed:", e instanceof Error ? e.message : String(e));
  }
}
