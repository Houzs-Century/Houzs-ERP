import type { Context } from "hono";
import type { Env } from "../types";
import { activeCompanySql } from "../scm/lib/companyScope";
import { aliasTargets, aliasedThreadSql } from "./mail-aliases";

type Ctx = Context<{ Bindings: Env }>;

/** True for a thread aliased `t` whose mailbox has no active address row in the active company, so no mail scope reaches it. */
export function unassignedThreadSql(c: Ctx): string {
  return `NOT EXISTS (SELECT 1 FROM email_addresses ua WHERE lower(ua.address) = lower(COALESCE(t.mailbox_address, '')) AND ua.active = 1${activeCompanySql(c, "ua.company_id")}) AND NOT ${aliasedThreadSql(c)}`;
}

/** True for a thread aliased `t` that no person has opened since its newest inbound mail. */
export const NOBODY_READ_SQL = `(t.unread = 1 AND NOT EXISTS (
  SELECT 1 FROM email_thread_reads rr
   WHERE rr.thread_id = t.id AND rr.read_at IS NOT NULL
     AND (t.last_inbound_at IS NULL OR rr.read_at >= t.last_inbound_at)))`;

/** Whether one mailbox address is outside every mail scope of the active company. */
export async function isUnassignedMailbox(c: Ctx, address: string | null): Promise<boolean> {
  const hit = await c.env.DB.prepare(
    `SELECT 1 AS hit FROM email_addresses WHERE lower(address) = lower(?) AND active = 1${activeCompanySql(c)} LIMIT 1`,
  )
    .bind(address ?? "")
    .first<{ hit: number }>();
  if (hit) return false;
  return !(await aliasTargets(c)).has((address ?? "").toLowerCase());
}

export type UnassignedMailbox = {
  address: string;
  addressId: string | null;
  label: string;
  state: "inactive" | "unregistered";
  threads: number;
  unread: number;
  lastMessageAt: string;
};

/** Every mailbox of the active company that holds mail nobody can reach, with its thread and unread counts. */
export async function unassignedMailboxes(c: Ctx): Promise<UnassignedMailbox[]> {
  const counts = await c.env.DB.prepare(
    `SELECT lower(COALESCE(t.mailbox_address, '')) AS address, COUNT(*) AS threads,
            SUM(CASE WHEN ${NOBODY_READ_SQL} THEN 1 ELSE 0 END) AS unread,
            MAX(t.last_message_at) AS last_message_at
       FROM email_threads t
      WHERE t.trashed_at IS NULL${activeCompanySql(c, "t.company_id")} AND ${unassignedThreadSql(c)}
      GROUP BY lower(COALESCE(t.mailbox_address, ''))`,
  ).all<{ address: string; threads: number | string; unread: number | string | null; last_message_at: string | null }>();
  const rows = counts.results;
  if (rows.length === 0) return [];

  const inactive = await c.env.DB.prepare(
    `SELECT id, address, label FROM email_addresses WHERE active = 0${activeCompanySql(c)}`,
  ).all<{ id: string; address: string; label: string | null }>();
  const byAddress = new Map(inactive.results.map((r) => [r.address.toLowerCase(), r]));

  return rows
    .map((r): UnassignedMailbox => {
      const known = byAddress.get(r.address);
      return {
        address: r.address,
        addressId: known?.id ?? null,
        label: known?.label ?? "",
        state: known ? "inactive" : "unregistered",
        threads: Number(r.threads),
        unread: Number(r.unread ?? 0),
        lastMessageAt: r.last_message_at ?? "",
      };
    })
    .sort((a, b) => b.threads - a.threads || a.address.localeCompare(b.address));
}
