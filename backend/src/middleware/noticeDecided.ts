import type { Context, Next } from "hono";
import { bumpConfigVersion } from "../services/configCache";
import type { Env } from "../types";

const DECIDES = [
  /^\/api\/scm\/so-amendments\/[^/]+\/(approve-so|approve-po|send|reject|purchaser-ok|flag-lane|lane|withdraw|supplier-confirm)$/,
  /^\/api\/scm\/po-amendments\/[^/]+\/(approve|reject|withdraw)$/,
  /^\/api\/scm\/(mfg-sales-orders|mfg-purchase-orders)\/[^/]+\/cancel-request\/(approve|reject|withdraw)$/,
  /^\/api\/scm\/payment-backdate-requests\/[^/]+\/(approve|reject)$/,
  /^\/api\/scm\/mfg-sales-orders\/[^/]+\/payment-backdate-requests\/[^/]+\/withdraw$/,
  /^\/api\/scm\/product-requests\/[^/]+(\/(approve|reject|withdraw|close|reopen))?$/,
  /^\/api\/scm\/payment-vouchers\/[^/]+\/(check|approve|reject|withdraw|post|cancel)$/,
  /^\/api\/attendance\/(ot|punch-fix|leave)\/[^/]+(\/review)?$/,
  /^\/api\/hr\/overtime(\/|$)/,
  /^\/api\/scm\/payment-vouchers$/,
  /^\/api\/scm\/delivery-problems\/[^/]+\/(count-delivered|rescheduled)$/,
  /^\/api\/fleet-maintenance\/breakdowns\/[^/]+$/,
  /^\/api\/assr$/,
  /^\/api\/assr\/\d+(\/(transition|archive|unarchive|reopen))?$/,
  /^\/api\/assr\/bulk\/(archive|unarchive)$/,
  /^\/api\/announcements\/[^/]+\/reject$/,
  /^\/api\/mcp-admin\/admin\/requests\/[^/]+\/(approve|reject)$/,
  /^\/api\/mcp-admin\/admin\/access$/,
];

export const decidesNotice = (method: string, path: string): boolean =>
  method !== "GET" && method !== "HEAD" && DECIDES.some((r) => r.test(path));

/** A decision changes what waits in every approver's bell, so their cached bell is dropped once it is saved. */
export async function noticeDecided(c: Context<{ Bindings: Env }>, next: Next): Promise<void> {
  await next();
  if (c.res.ok && decidesNotice(c.req.method, c.req.path)) await bumpConfigVersion(c.env, "banner");
}
