import { LANE_NOTICE_LABEL } from "../services/amendmentNotify";
import { assrOpenStageSql } from "../services/assrStages";

export type ApprovalState =
  | "waiting" | "approved" | "rejected" | "withdrawn" | "moved" | "sent_back" | "cancelled" | "handled";

/** What became of the thing a To do notice asks about, as the bell reads it. */
export type NoticeApproval = {
  kind: "so" | "po" | "cancel" | "backdate" | "product" | "pv" | "hr"
    | "post" | "case" | "problem" | "breakdown" | "tf" | "mail" | "team" | "ai";
  state: ApprovalState;
  by: string | null;
  byMe: boolean;
  at: string | null;
  companyId: number | null;
  docId: string | null;
  docNo: string | null;
};

export type NoticeFact = {
  nid: string;
  kind: NoticeApproval["kind"];
  dupe: string;
  co: number | null;
  doc: string | null;
  no: string | null;
  state: ApprovalState;
  uid: number | null;
  who: string | null;
  at: string | null;
};

type FactDb = Pick<D1Database, "prepare" | "batch">;

const TAGS = ["so_amendment", "po_amendment", "document_cancel", "payment_backdate", "product_request", "pv_approval", "hr_request",
  "announcement_approval", "service_case_sla", "delivery_problem", "fleet_breakdown", "tf_due", "mail_ack", "ack_escalation", "ai_connector"];
const KEEP_DECIDED_DAYS = 7;
const MAX_NOTICES = 300;
const TIME_LIMIT_SQL = "SET LOCAL statement_timeout = '5s'";

const laneLabelSql = `CASE d.lane ${Object.entries(LANE_NOTICE_LABEL).map(([lane, label]) => `WHEN '${lane}' THEN '${label}'`).join(" ")} END`;

const hrSql = (kind: "leave" | "punch" | "ot", table: string) => `
  SELECT m.id AS nid, 'hr' AS kind, m.source AS dupe, m.p2::int AS co, m.p5 AS doc, NULL::text AS no,
         CASE WHEN d.id IS NULL THEN 'withdrawn' WHEN d.status = 'PENDING' THEN 'waiting'
              WHEN d.status = 'REJECTED' THEN 'rejected' ELSE 'approved' END AS state,
         d.reviewed_by::int AS uid, NULL::text AS who, d.reviewed_at AS at
    FROM mine m LEFT JOIN public.${table} d ON d.id::text = m.p5 AND d.company_id::text = m.p2
   WHERE m.tag = 'hr_request' AND m.p3 = '${kind}' AND m.p4 = 'do'`;

const doneSql = (waiting: string) => `CASE WHEN ${waiting} THEN 'waiting' ELSE 'handled' END`;
const caseOpenSql = `c.archived_at IS NULL AND ${assrOpenStageSql("c")}`;
const onlyOne = (column: string) => `CASE WHEN count(*) = 1 THEN min(${column}) END`;

const caseSql = (kinds: string, join: string, late: string, doneAt: string) => `
  SELECT m.id, 'case', m.source, CASE WHEN count(DISTINCT c.company_id) = 1 THEN min(c.company_id)::int END,
         ${onlyOne("c.id::text")}, ${onlyOne("c.assr_no")}, ${doneSql(`bool_or(${caseOpenSql} AND ${late})`)},
         NULL::int, NULL::text, max(${doneAt})::timestamptz
    FROM mine m
    JOIN LATERAL unnest(string_to_array(m.p4, ',')) v(id) ON true
    ${join}
   WHERE m.tag = 'service_case_sla' AND m.p3 IN (${kinds})
   GROUP BY m.id, m.source`;

const HANDLED_SQL = [
  `SELECT m.id, 'post', m.p3, NULL::int, m.p3, NULL::text,
         CASE WHEN d.id IS NULL THEN 'withdrawn' WHEN d.voided_at IS NOT NULL THEN 'cancelled'
              WHEN d.approval_status = 'PENDING_APPROVAL' THEN 'waiting' WHEN d.approval_status = 'REJECTED' THEN 'rejected'
              WHEN d.approval_status = 'DRAFT' THEN 'withdrawn' ELSE 'approved' END,
         COALESCE(d.voided_by, d.reviewed_by)::int, NULL::text, COALESCE(d.voided_at, d.reviewed_at)::timestamptz
    FROM mine m LEFT JOIN public.announcements d ON d.id = m.p3
   WHERE m.tag = 'announcement_approval' AND m.p3 <> ''`,
  caseSql(
    "'half', 'approaching', 'breach'",
    "JOIN public.assr_stage_history h ON h.id::text = v.id JOIN public.assr_cases c ON c.id = h.assr_id",
    `h.exited_at IS NULL AND h.target_days > 0 AND h.entered_at::timestamptz + interval '1 day' * h.target_days::float8
       * CASE m.p3 WHEN 'half' THEN 0.5 WHEN 'approaching' THEN 0.8 ELSE 1 END <= (?2::text)::timestamptz`,
    "h.exited_at",
  ),
  caseSql(
    "'late'",
    "JOIN public.assr_cases c ON c.id::text = v.id",
    "c.deadline_at IS NOT NULL AND left(c.deadline_at, 10) < left(?2::text, 10)",
    "c.closed_at",
  ),
  `SELECT m.id, 'problem', m.source, d.company_id::int, d.id::text, d.do_number,
         ${doneSql(`d.resolution IS NULL AND (d.assr_case_id IS NULL OR d.holds_invoice AND NOT ${assrOpenStageSql("c")})`)},
         d.resolved_by::int, NULL::text, d.resolved_at
    FROM mine m
    JOIN scm.delivery_issues d ON d.id::text = m.p3
    LEFT JOIN public.assr_cases c ON c.id = d.assr_case_id
   WHERE m.tag = 'delivery_problem'`,
  `SELECT m.id, 'breakdown', m.source, NULL::int, d.lorry_id::text, NULL::text, ${doneSql("d.status <> 'RESOLVED'")},
         NULL::int, NULL::text, d.recovery_time
    FROM mine m JOIN scm.lorry_breakdown_cases d ON d.id::text = m.p3
   WHERE m.tag = 'fleet_breakdown'`,
  `SELECT m.id, 'tf', m.source, m.p2::int, NULL::text, NULL::text, 'waiting', NULL::int, NULL::text, NULL::timestamptz
    FROM mine m WHERE m.tag = 'tf_due' AND m.p2 ~ '^[0-9]{1,9}$' AND m.expires_at > ?2::text`,
  `SELECT m.id, 'mail', m.source, COALESCE(o.company_id, e.company_id)::int, o.id, NULL::text, ${doneSql("k.acked_at IS NULL")},
         k.user_id::int, NULL::text, k.acked_at::timestamptz
    FROM mine m
    JOIN public.email_message_acks k ON k.message_id = m.p3 AND k.user_id::text = ?1::text
    JOIN public.email_messages e ON e.id = m.p3
    LEFT JOIN LATERAL (SELECT t.id, t.company_id FROM public.email_messages x
            JOIN public.email_threads t ON t.id = x.thread_id
            JOIN public.users me ON me.id = k.user_id
           WHERE x.direction = 'inbound' AND x.message_id = e.message_id
             AND (lower(t.mailbox_address) IN (lower(me.email), lower(me.email_alias))
                  OR EXISTS (SELECT 1 FROM public.email_addresses a
                              WHERE a.active = 1 AND a.assigned_user_id = me.id AND lower(a.address) = lower(t.mailbox_address)))
           ORDER BY x.created_at LIMIT 1) o ON true
   WHERE m.tag = 'mail_ack'`,
  `SELECT m.id, 'team', m.source, NULL::int, d.id, NULL::text,
         ${doneSql("d.is_active = 1 AND d.voided_at IS NULL AND (d.expires_at IS NULL OR d.expires_at > ?2::text OR d.category = 'SOP') AND t.pending > 0")},
         NULL::int, NULL::text, CASE WHEN t.pending = 0 THEN t.last_ack::timestamptz END
    FROM mine m
    JOIN public.announcements d ON d.id = m.p3
    JOIN LATERAL (SELECT count(*) FILTER (WHERE k.user_id IS NULL) AS pending, max(k.acked_at) AS last_ack
            FROM unnest(string_to_array(m.p4, ',')) v(id)
            JOIN public.users w ON w.id::text = v.id AND w.status = 'active'
            LEFT JOIN public.announcement_acks k ON k.announcement_id = m.p3 AND k.user_id = w.id) t ON true
   WHERE m.tag = 'ack_escalation'`,
  `SELECT m.id, 'ai', m.source, NULL::int, d.id, NULL::text,
         CASE d.status WHEN 'pending' THEN 'waiting' WHEN 'rejected' THEN 'rejected' ELSE 'approved' END,
         d.decided_by::int, NULL::text, d.decided_at
    FROM mine m JOIN public.mcp_access_requests d ON d.id = m.p3
   WHERE m.tag = 'ai_connector'`,
];

/** One row per To do notice of one reader, with the state of its document. The reader's id is ?1, now ?2, the oldest decision still shown ?3. */
export const noticeFactsSql = (companySql: string): string => `
WITH mine AS (
  SELECT a.id, a.title, a.body, a.source, a.created_at::timestamptz AS sent, a.expires_at,
         split_part(a.source, ':', 1) AS tag, split_part(a.source, ':', 2) AS p2, split_part(a.source, ':', 3) AS p3,
         split_part(a.source, ':', 4) AS p4, split_part(a.source, ':', 5) AS p5,
         CASE split_part(a.source, ':', 1)
              WHEN 'so_amendment' THEN substring(a.title FROM '^SO amendment (.+) needs ')
              WHEN 'po_amendment' THEN substring(a.title FROM '^PO amendment (.+) needs confirmation$')
              WHEN 'document_cancel' THEN substring(a.title FROM ' ([^ ]+) — cancellation needs ')
              WHEN 'payment_backdate' THEN substring(a.title FROM '^(.+) — backdated payment needs approval$')
              WHEN 'product_request' THEN substring(a.title FROM '^(.+) — product request needs approval$') END AS no,
         CASE split_part(a.source, ':', 1)
              WHEN 'so_amendment' THEN substring(a.title FROM ' needs (approval|Purchaser OK)$')
              WHEN 'document_cancel' THEN COALESCE(substring(a.title FROM 'needs (level-[12]) approval$'), 'level-1') END AS ask
    FROM public.announcements a
   WHERE a.is_active = 1 AND a.target_type = 'USER_IDS'
     AND split_part(a.source, ':', 1) IN (${TAGS.map((t) => `'${t}'`).join(", ")})
     AND ',' || translate(COALESCE(a.target_user_ids, ''), '[] ', '') || ',' LIKE '%,' || ?1::text || ',%'
), facts AS MATERIALIZED (
  SELECT m.id AS nid, 'so' AS kind, m.title AS dupe, d.company_id::int AS co, d.id::text AS doc, d.so_doc_no AS no,
         CASE WHEN d.status::text = 'REQUESTED' AND d.pair_approved_at IS NULL THEN
                CASE WHEN m.ask = 'Purchaser OK' THEN CASE WHEN d.purchaser_ok_at IS NULL THEN 'waiting' ELSE 'approved' END
                     WHEN position('waiting for ' IN m.body) > 0 AND d.lane IS NOT NULL
                      AND position('waiting for ' || (${laneLabelSql}) || ' approval' IN m.body) = 0 THEN 'moved'
                     ELSE 'waiting' END
              WHEN d.resolution = 'WITHDRAWN' THEN 'withdrawn'
              WHEN d.status::text = 'REJECTED' THEN 'rejected' ELSE 'approved' END AS state,
         s.user_id::int AS uid, s.name AS who,
         CASE WHEN d.status::text = 'REJECTED' THEN COALESCE(d.rejected_at, d.updated_at)
              WHEN m.ask = 'Purchaser OK' AND d.purchaser_ok_at IS NOT NULL THEN d.purchaser_ok_at
              ELSE COALESCE(d.pair_approved_at, d.so_approved_at, d.updated_at) END AS at
    FROM mine m
    JOIN scm.so_amendments d ON d.amendment_no = m.no
    LEFT JOIN scm.staff s ON s.id = CASE WHEN d.status::text = 'REJECTED' THEN d.rejected_by
         WHEN m.ask = 'Purchaser OK' AND d.purchaser_ok_at IS NOT NULL THEN d.purchaser_ok_by
         ELSE COALESCE(d.pair_approved_by, d.so_approved_by) END
   WHERE m.tag = 'so_amendment' AND m.ask IS NOT NULL
  UNION ALL
  SELECT m.id, 'po', m.title, d.company_id::int, d.id::text, d.po_number,
         CASE WHEN d.status::text = 'REQUESTED' THEN 'waiting' WHEN d.resolution = 'WITHDRAWN' THEN 'withdrawn'
              WHEN d.status::text = 'REJECTED' THEN 'rejected' ELSE 'approved' END,
         s.user_id::int, s.name,
         CASE WHEN d.status::text = 'REJECTED' THEN COALESCE(d.rejected_at, d.updated_at) ELSE COALESCE(d.approved_at, d.updated_at) END
    FROM mine m
    JOIN scm.po_amendments d ON d.amendment_no = m.no
    LEFT JOIN scm.staff s ON s.id = CASE WHEN d.status::text = 'REJECTED' THEN d.rejected_by ELSE d.approved_by END
   WHERE m.tag = 'po_amendment'
  UNION ALL
  SELECT m.id, 'cancel', m.ask || d.id::text, d.company_id::int, d.id::text, d.doc_number,
         CASE WHEN m.ask = 'level-2' AND d.l2_at IS NOT NULL OR m.ask <> 'level-2' AND d.l1_at IS NOT NULL THEN 'approved'
              WHEN d.status = 'WITHDRAWN' THEN 'withdrawn' WHEN d.status = 'REJECTED' THEN 'rejected' ELSE 'waiting' END,
         (CASE WHEN m.ask = 'level-2' AND d.l2_at IS NOT NULL THEN d.l2_by WHEN m.ask <> 'level-2' AND d.l1_at IS NOT NULL THEN d.l1_by ELSE d.rejected_by END)::int,
         CASE WHEN m.ask = 'level-2' AND d.l2_at IS NOT NULL THEN d.l2_by_name WHEN m.ask <> 'level-2' AND d.l1_at IS NOT NULL THEN d.l1_by_name ELSE d.rejected_by_name END,
         CASE WHEN m.ask = 'level-2' AND d.l2_at IS NOT NULL THEN d.l2_at WHEN m.ask <> 'level-2' AND d.l1_at IS NOT NULL THEN d.l1_at ELSE COALESCE(d.rejected_at, d.updated_at) END
    FROM mine m
    JOIN LATERAL (SELECT r.* FROM scm.document_cancel_requests r
           WHERE r.doc_number = m.no AND CASE WHEN m.p3 <> '' THEN r.id::text = m.p3 ELSE r.requested_at <= m.sent + interval '1 minute' END
           ORDER BY r.requested_at DESC LIMIT 1) d ON true
   WHERE m.tag = 'document_cancel' AND m.title LIKE '%— cancellation needs %approval'
  UNION ALL
  SELECT m.id, 'backdate', d.id::text, d.company_id::int, d.id::text, d.so_doc_no,
         CASE d.status WHEN 'REQUESTED' THEN 'waiting' ELSE lower(d.status) END,
         CASE WHEN d.status = 'WITHDRAWN' THEN NULL ELSE d.decided_by::int END,
         CASE WHEN d.status = 'WITHDRAWN' THEN NULL ELSE d.decided_by_name END, COALESCE(d.decided_at, d.updated_at)
    FROM mine m
    JOIN LATERAL (SELECT r.* FROM scm.so_payment_backdate_requests r
           WHERE r.so_doc_no = m.no
             AND CASE WHEN m.p3 <> '' THEN r.id::text = m.p3 ELSE r.requested_at <= m.sent + interval '1 minute' END
           ORDER BY r.requested_at DESC LIMIT 1) d ON true
   WHERE m.tag = 'payment_backdate'
  UNION ALL
  SELECT m.id, 'product', m.title, d.company_id::int, d.id::text, d.request_no,
         CASE WHEN d.status = 'REQUESTED' THEN 'waiting' WHEN d.status IN ('REJECTED', 'WITHDRAWN') THEN lower(d.status) ELSE 'approved' END,
         NULL::int, CASE WHEN d.status = 'WITHDRAWN' THEN NULL ELSE d.decided_by END, COALESCE(d.decided_at, d.updated_at)
    FROM mine m
    JOIN scm.product_requests d ON d.request_no = m.no
   WHERE m.tag = 'product_request'
  UNION ALL
  SELECT m.id, 'pv', m.source, max(d.company_id)::int, CASE WHEN m.p3 <> '' THEN m.p3 END, NULL::text,
         CASE WHEN bool_or(d.status::text = 'DRAFT' AND d.checked_at IS NOT NULL AND d.approved_at IS NULL) THEN 'waiting'
              WHEN bool_and(d.status::text = 'POSTED' OR d.approved_at IS NOT NULL AND d.status::text = 'DRAFT') THEN 'approved'
              WHEN count(*) > 1 THEN 'handled'
              WHEN bool_and(d.status::text = 'CANCELLED') THEN 'cancelled' ELSE 'sent_back' END,
         NULL::int, CASE WHEN count(DISTINCT d.approved_by) = 1 AND bool_and(d.approved_by IS NOT NULL) THEN min(d.approved_by) END,
         max(COALESCE(d.approved_at, d.posted_at, d.updated_at))
    FROM mine m
    JOIN LATERAL unnest(string_to_array(CASE WHEN m.p3 <> '' THEN m.p3 ELSE m.p4 END, ',')) v(id) ON true
    JOIN scm.payment_vouchers d ON d.id::text = v.id AND d.company_id::text = m.p2
   WHERE m.tag = 'pv_approval'
   GROUP BY m.id, m.source, m.p3
  UNION ALL ${hrSql("leave", "hr_leave_requests")}
  UNION ALL ${hrSql("punch", "hr_punch_corrections")}
  UNION ALL ${hrSql("ot", "hr_ot_claims")}
  UNION ALL ${HANDLED_SQL.join("\n  UNION ALL ")}
)
SELECT f.nid, f.kind, f.dupe, f.co, f.doc, f.no, f.state, f.uid, COALESCE(f.who, u.name) AS who,
       to_char(f.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at
  FROM facts f
  JOIN mine m ON m.id = f.nid
  LEFT JOIN public.users u ON u.id = f.uid
 WHERE (f.state = 'waiting' OR m.expires_at IS NULL OR m.expires_at > ?2::text OR f.at > (?3::text)::timestamptz)
   AND (f.co IS NULL OR (true${companySql}))
 ORDER BY m.sent DESC, f.nid
 LIMIT ${MAX_NOTICES}`;

const isStatementTimeout = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === "57014";

/** The reader's To do notices, newest first. `tfOwed` answers whether a company still has a trade finance repayment to make; a reminder it cannot answer for is left out. */
export async function loadNoticeFacts(
  db: FactDb, userId: number, now: number, companySql: string, tfOwed: (companyId: number) => Promise<boolean>,
): Promise<NoticeFact[]> {
  const binds = [String(userId), new Date(now).toISOString(), new Date(now - KEEP_DECIDED_DAYS * 86_400_000).toISOString()];
  const read = () => db.batch([db.prepare(TIME_LIMIT_SQL), db.prepare(noticeFactsSql(companySql)).bind(...binds)]);
  const [, rows] = await read().catch((e: unknown) => {
    if (isStatementTimeout(e)) throw e;
    return read();
  });
  const facts = [...(rows as unknown as NoticeFact[])];
  const companies = [...new Set(facts.filter((f) => f.kind === "tf").map((f) => Number(f.co)))];
  const owed = new Map<number, boolean>();
  await Promise.all(companies.map(async (co) => {
    try {
      owed.set(co, await tfOwed(co));
    } catch (e) {
      console.error(`[notices] trade finance of company ${co} not read:`, e instanceof Error ? e.message : String(e));
    }
  }));
  return facts.flatMap((f): NoticeFact[] => {
    if (f.kind !== "tf") return [f];
    const still = owed.get(Number(f.co));
    return still === undefined ? [] : [{ ...f, state: still ? "waiting" : "handled" }];
  });
}

const sameName = (a: string | null, b: string | null) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

export type SettledNotices = {
  approvals: Map<string, NoticeApproval>;
  repeated: Set<string>;
};

/** `facts` newest first. A step decided by the reader is `byMe`; tables that keep only a name are matched on it. */
export function settleNotices(facts: NoticeFact[], reader: { id: number; name: string | null }): SettledNotices {
  const approvals = new Map<string, NoticeApproval>();
  const repeated = new Set<string>();
  const seen = new Set<string>();
  for (const f of facts) {
    const key = `${f.kind}:${f.co ?? ""}:${f.dupe}`;
    if (seen.has(key)) {
      repeated.add(f.nid);
      continue;
    }
    seen.add(key);
    const open = f.state === "waiting" || f.state === "moved" || f.state === "withdrawn";
    const by = open ? null : (f.who?.trim() || null);
    approvals.set(f.nid, {
      kind: f.kind,
      state: f.state,
      by,
      byMe: !open && (f.uid != null ? Number(f.uid) === reader.id : sameName(by, reader.name)),
      at: f.state === "waiting" ? null : f.at,
      companyId: f.co == null ? null : Number(f.co),
      docId: f.doc,
      docNo: f.no,
    });
  }
  return { approvals, repeated };
}

/** Has the reader seen this notice as it now stands? A decision by someone else after they opened it is news again. */
export function seenAsItStands(a: NoticeApproval, ackedAt: string | null | undefined): boolean {
  if (a.state !== "waiting" && a.byMe) return true;
  if (ackedAt == null) return false;
  if (a.state === "waiting" || !a.at) return true;
  return Date.parse(ackedAt) >= Date.parse(a.at);
}
