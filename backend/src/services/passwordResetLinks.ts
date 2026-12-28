import type { Env } from "../types";

/** A new password or a new sign-in email ends every reset link already sent for that account. */
export async function cancelResetLinks(env: Env, userId: number): Promise<void> {
  await env.DB.prepare(`UPDATE password_resets SET consumed_at = datetime('now') WHERE user_id = ? AND consumed_at IS NULL`)
    .bind(userId)
    .run();
}
