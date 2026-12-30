import type { MiddlewareHandler } from "hono";
import { getSupabaseService } from "../db/supabase";
import { POSTAGE_OFF, postageIsOn } from "../scm/lib/postage-switch";
import type { Env } from "../types";

/** Open while postage by SPX is off: the courier's own messages about parcels under way, and the settings IT fills in first. */
const ALWAYS_OPEN = ["/api/tms/health", "/api/tms/webhooks/", "/api/tms/settings/"];

/**
 * Passes every `/api/tms/*` request on to the TMS Worker as it came, and its answer back. Mounted BEFORE the ERP's
 * `auth`: the TMS checks the session pass itself, and the courier's webhook has no ERP sign-in at all.
 * While postage by SPX is off (scm/lib/postage-switch.ts) only `ALWAYS_OPEN` goes on.
 * A 502 carries no `message`: a write may have gone through, and the page then says that itself (`lostAnswer`, tmsClient.ts).
 */
export const tmsForward: MiddlewareHandler<{ Bindings: Env }> = async (c) => {
  const tms = c.env.TMS_API;
  if (!tms) return c.json({ error: "courier_not_connected", message: "Courier is not available yet, please contact IT." }, 503);
  const { pathname } = new URL(c.req.url);
  if (c.req.method !== "OPTIONS" && !ALWAYS_OPEN.some((open) => pathname.startsWith(open))) {
    const on = await postageIsOn(getSupabaseService(c.env)).catch((e: Error) => e);
    if (on instanceof Error) {
      console.error("[tms-forward]", on);
      return c.json({ error: "postage_switch_unread", message: "Could not check whether postage by SPX is on. Nothing was sent. Please try again." }, 503);
    }
    if (!on) return c.json(POSTAGE_OFF, 409);
  }
  try {
    return await tms.fetch(c.req.raw);
  } catch (e) {
    console.error("[tms-forward] the TMS did not answer:", e instanceof Error ? e.message : e);
    return c.json({ error: "tms_no_answer" }, 502);
  }
};
