import { Hono } from "hono";
import type { Env } from "../types";
import { activeCompanySql } from "../scm/lib/companyScope";
import { MY_READ_JOIN, MY_UNREAD_SQL } from "../lib/mail-reads";
import { withThreadAttachments } from "../lib/mail-thread-attachments";
import { unassignedMailboxes, unassignedThreadSql } from "../lib/mail-unassigned";
import { isMailAdmin, rowToThread, type ThreadRow } from "./mail-center";

const app = new Hono<{ Bindings: Env }>();
const NOT_ADMIN = "You do not have permission to manage the Mail Center.";

app.get("/unassigned", async (c) => {
  if (!isMailAdmin(c.get("user"))) return c.json({ error: NOT_ADMIN }, 403);
  c.header("Cache-Control", "no-store");
  const mailboxes = await unassignedMailboxes(c);
  return c.json({
    mailboxes,
    threads: mailboxes.reduce((n, m) => n + m.threads, 0),
    unread: mailboxes.reduce((n, m) => n + m.unread, 0),
  });
});

app.get("/unassigned/threads", async (c) => {
  if (!isMailAdmin(c.get("user"))) return c.json({ error: NOT_ADMIN }, 403);
  c.header("Cache-Control", "no-store");

  let pageSize = Number(c.req.query("pageSize") ?? 50);
  if (!Number.isFinite(pageSize) || pageSize <= 0) pageSize = 50;
  pageSize = Math.min(pageSize, 500);
  let page = Number(c.req.query("page") ?? 1);
  if (!Number.isFinite(page) || page < 1) page = 1;
  const offset = (page - 1) * pageSize;

  const where = [`t.trashed_at IS NULL${activeCompanySql(c, "t.company_id")}`, unassignedThreadSql(c)];
  const binds: string[] = [];
  const mailbox = c.req.query("mailbox");
  if (mailbox != null) {
    where.push("lower(COALESCE(t.mailbox_address, '')) = ?");
    binds.push(mailbox.trim().toLowerCase());
  }
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  if (q) {
    where.push("(LOWER(t.subject) LIKE ? OR LOWER(t.counterparty_email) LIKE ? OR LOWER(t.counterparty_name) LIKE ? OR LOWER(t.last_snippet) LIKE ?)");
    binds.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  const whereSql = where.join(" AND ");

  const countRow = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM email_threads t WHERE ${whereSql}`)
    .bind(...binds)
    .first<{ n: number | string }>();
  const total = Number(countRow?.n ?? 0);

  const res = await c.env.DB.prepare(
    `SELECT t.*, 0 AS has_outbound, ${MY_UNREAD_SQL} AS my_unread
       FROM email_threads t ${MY_READ_JOIN}
      WHERE ${whereSql}
      ORDER BY t.last_message_at DESC NULLS LAST LIMIT ? OFFSET ?`,
  )
    .bind(c.get("userId") ?? 0, ...binds, pageSize, offset)
    .all<ThreadRow>();
  const threads = await withThreadAttachments(c.env.DB, (res.results ?? []).map(rowToThread), activeCompanySql(c, "m.company_id"));
  return c.json({ threads, total, hasMore: offset + threads.length < total, page, pageSize });
});

export default app;
