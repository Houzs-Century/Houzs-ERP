import type { MiddlewareHandler } from "hono";
import type { Env } from "../types";

/**
 * Passes every `/api/tms/*` request on to the TMS Worker as it came, and its answer back. Mounted BEFORE the ERP's
 * `auth`: the TMS checks the session pass itself, and the courier's webhook has no ERP sign-in at all.
 * A 502 carries no `message`: a write may have gone through, and the page then says that itself (`lostAnswer`, tmsClient.ts).
 */
export const tmsForward: MiddlewareHandler<{ Bindings: Env }> = async (c) => {
  const tms = c.env.TMS_API;
  if (!tms) return c.json({ error: "courier_not_connected", message: "Courier is not available yet, please contact IT." }, 503);
  try {
    return await tms.fetch(c.req.raw);
  } catch (e) {
    console.error("[tms-forward] the TMS did not answer:", e instanceof Error ? e.message : e);
    return c.json({ error: "tms_no_answer" }, 502);
  }
};
