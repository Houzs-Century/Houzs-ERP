import type { Env } from "../types";

/** When this call arrived: now, or for a call kept during maintenance the moment the sender made it. */
export const arrivedAt = (env: Pick<Env, "KEPT_ARRIVED_AT">): Date => (env.KEPT_ARRIVED_AT ? new Date(env.KEPT_ARRIVED_AT) : new Date());

/** As `created_at` columns hold it: 2030-01-15T02:00:00Z. */
export const arrivalStamp = (env: Pick<Env, "KEPT_ARRIVED_AT">): string => `${arrivedAt(env).toISOString().slice(0, 19)}Z`;

/** As `datetime('now')` writes it: 2030-01-15 02:00:00. */
export const arrivalSqlTime = (env: Pick<Env, "KEPT_ARRIVED_AT">): string => arrivedAt(env).toISOString().slice(0, 19).replace("T", " ");
