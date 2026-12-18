import { Hono } from "hono";
import type { Env } from "../types";
import { activeCompanySql } from "../scm/lib/companyScope";
import { MY_READ_JOIN, MY_UNREAD_SQL } from "../lib/mail-reads";
import { departmentIdsOf } from "../lib/mail-access";
import { mailboxOf } from "../lib/mail-aliases";
import { getMailScope, isMailAdmin } from "./mail-center";

const app = new Hono<{ Bindings: Env }>();

type SummaryRow = {
  mailbox_address: string | null;
  unread: number | string | null;
  open: number | string | null;
  oldest_unanswered_at: string | Date | null;
};

export type MailboxSummary = { address: string; unread: number; open: number; oldestUnansweredAt: string | null };

function iso(v: string | Date | null): string | null {
  if (v == null) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function earlier(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a < b ? a : b;
}

/** Per-mailbox inbox figures for the Mail Center department tabs and the Management overview. */
app.get("/dept-summary", async (c) => {
  c.header("Cache-Control", "no-store");
  const scope = await getMailScope(c);
  const user = c.get("user");
  const userId = scope.userId;
  const myDepartmentIds = userId == null ? [] : await departmentIdsOf(c.env.DB, userId, user?.department_id ?? null);
  const companyScope = scope.level === "company" || isMailAdmin(user);
  if (scope.readable.length === 0) return c.json({ companyScope, myDepartmentIds, mailboxes: [] });

  const ph = scope.readable.map(() => "?").join(", ");
  // company-scope: activeCompanySql pins t.company_id to the active company; mailboxes are the caller's readable set.
  const res = await c.env.DB.prepare(
    `SELECT t.mailbox_address,
            SUM(CASE WHEN (${MY_UNREAD_SQL}) = 1 THEN 1 ELSE 0 END) AS unread,
            COUNT(*) AS open,
            MIN(CASE WHEN t.last_direction = 'inbound' THEN t.last_message_at ELSE NULL END) AS oldest_unanswered_at
       FROM email_threads t ${MY_READ_JOIN}
      WHERE t.trashed_at IS NULL AND t.status = 'open'${activeCompanySql(c, "t.company_id")}
        AND LOWER(t.mailbox_address) IN (${ph})
      GROUP BY t.mailbox_address`,
  )
    .bind(userId ?? 0, ...scope.readable)
    .all<SummaryRow>();

  const byMailbox = new Map<string, MailboxSummary>();
  for (const r of res.results ?? []) {
    const address = mailboxOf(scope.aliasOf, r.mailbox_address).toLowerCase();
    if (!address) continue;
    const prev = byMailbox.get(address) ?? { address, unread: 0, open: 0, oldestUnansweredAt: null };
    prev.unread += Number(r.unread ?? 0);
    prev.open += Number(r.open ?? 0);
    prev.oldestUnansweredAt = earlier(prev.oldestUnansweredAt, iso(r.oldest_unanswered_at));
    byMailbox.set(address, prev);
  }
  return c.json({ companyScope, myDepartmentIds, mailboxes: [...byMailbox.values()] });
});

export default app;
