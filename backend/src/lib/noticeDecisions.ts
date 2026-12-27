import { LANE_NOTICE_LABEL } from "../services/amendmentNotify";

export type ApprovalState =
  | "waiting" | "approved" | "rejected" | "withdrawn" | "moved" | "sent_back" | "cancelled" | "handled";

/** What became of the document an approval notice asks about, as the bell reads it. */
export type NoticeApproval = {
  kind: "so" | "po" | "cancel" | "backdate" | "product" | "pv" | "hr";
  state: ApprovalState;
  by: string | null;
  byMe: boolean;
  at: string | null;
  companyId: number;
  docId: string | null;
  docNo: string | null;
};

export type NoticeFact = {
  nid: string;
  kind: NoticeApproval["kind"];
  dupe: string;
  co: number;
  doc: string | null;
  no: string | null;
  state: ApprovalState;
  uid: number | null;
  who: string | null;
  at: string | null;
};

type FactDb = { prepare(q: string): { bind(...a: unknown[]): { all<T>(): Promise<{ results?: T[] }> } } };

const TAGS = ["so_amendment", "po_amendment", "document_cancel", "payment_backdate", "product_request", "pv_approval", "hr_request"];
const KEEP_DECIDED_DAYS = 7;
const MAX_NOTICES = 300;

const laneLabelSql = `CASE d.lane ${Object.entries(LANE_NOTICE_LABEL).map(([lane, label]) => `WHEN '${lane}' THEN '${label}'`).join(" ")} END`;

const hrSql = (kind: "leave" | "punch" | "ot", table: string) => `
  SELECT m.id AS nid, 'hr' AS kind, m.source AS dupe, m.p2::int AS co, m.p5 AS doc, NULL::text AS no,
         CASE WHEN d.id IS NULL THEN 'withdrawn' WHEN d.status = 'PENDING' THEN 'waiting'
              WHEN d.status = 'REJECTED' THEN 'rejected' ELSE 'approved' END AS state,
         d.reviewed_by::int AS uid, NULL::text AS who, d.reviewed_at AS at
    FROM mine m LEFT JOIN public.${table} d ON d.id::text = m.p5 AND d.company_id::text = m.p2
   WHERE m.tag = 'hr_request' AND m.p3 = '${kind}' AND m.p4 = 'do'`;

/** One row per approval notice of one reader, with the state of its document. The reader's id is ?1, now ?2, the oldest decision still shown ?3. */
export const noticeFactsSql = (companySql: string): string => `
WITH mine AS (
  SELECT a.id, a.title, a.body, a.source, a.created_at::timestamptz AS sent, a.expires_at,
         split_part(a.source, ':', 1) AS tag, split_part(a.source, ':', 2) AS p2, split_part(a.source, ':', 3) AS p3,
         split_part(a.source, ':', 4) AS p4, split_part(a.source, ':', 5) AS p5
    FROM public.announcements a
   WHERE a.is_active = 1 AND a.target_type = 'USER_IDS'
     AND split_part(a.source, ':', 1) IN (${TAGS.map((t) => `'${t}'`).join(", ")})
     AND ',' || translate(COALESCE(a.target_user_ids, ''), '[] ', '') || ',' LIKE '%,' || ?1::text || ',%'
), facts AS (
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
    FROM (SELECT mine.*, substring(title FROM '^SO amendment (.+) needs ') AS no, substring(title FROM ' needs (approval|Purchaser OK)$') AS ask
            FROM mine WHERE tag = 'so_amendment') m
    JOIN scm.so_amendments d ON d.amendment_no = m.no
    LEFT JOIN scm.staff s ON s.id = CASE WHEN d.status::text = 'REJECTED' THEN d.rejected_by
         WHEN m.ask = 'Purchaser OK' AND d.purchaser_ok_at IS NOT NULL THEN d.purchaser_ok_by
         ELSE COALESCE(d.pair_approved_by, d.so_approved_by) END
   WHERE m.ask IS NOT NULL
  UNION ALL
  SELECT m.id, 'po', m.title, d.company_id::int, d.id::text, d.po_number,
         CASE WHEN d.status::text = 'REQUESTED' THEN 'waiting' WHEN d.resolution = 'WITHDRAWN' THEN 'withdrawn'
              WHEN d.status::text = 'REJECTED' THEN 'rejected' ELSE 'approved' END,
         s.user_id::int, s.name,
         CASE WHEN d.status::text = 'REJECTED' THEN COALESCE(d.rejected_at, d.updated_at) ELSE COALESCE(d.approved_at, d.updated_at) END
    FROM mine m
    JOIN scm.po_amendments d ON d.amendment_no = substring(m.title FROM '^PO amendment (.+) needs confirmation$')
    LEFT JOIN scm.staff s ON s.id = CASE WHEN d.status::text = 'REJECTED' THEN d.rejected_by ELSE d.approved_by END
   WHERE m.tag = 'po_amendment'
  UNION ALL
  SELECT m.id, 'cancel', m.ask || d.id::text, d.company_id::int, d.id::text, d.doc_number,
         CASE WHEN m.ask = 'level-2' AND d.l2_at IS NOT NULL OR m.ask <> 'level-2' AND d.l1_at IS NOT NULL THEN 'approved'
              WHEN d.status = 'WITHDRAWN' THEN 'withdrawn' WHEN d.status = 'REJECTED' THEN 'rejected' ELSE 'waiting' END,
         (CASE WHEN m.ask = 'level-2' AND d.l2_at IS NOT NULL THEN d.l2_by WHEN m.ask <> 'level-2' AND d.l1_at IS NOT NULL THEN d.l1_by ELSE d.rejected_by END)::int,
         CASE WHEN m.ask = 'level-2' AND d.l2_at IS NOT NULL THEN d.l2_by_name WHEN m.ask <> 'level-2' AND d.l1_at IS NOT NULL THEN d.l1_by_name ELSE d.rejected_by_name END,
         CASE WHEN m.ask = 'level-2' AND d.l2_at IS NOT NULL THEN d.l2_at WHEN m.ask <> 'level-2' AND d.l1_at IS NOT NULL THEN d.l1_at ELSE COALESCE(d.rejected_at, d.updated_at) END
    FROM (SELECT mine.*, substring(title FROM ' ([^ ]+) — cancellation needs ') AS no,
                 COALESCE(substring(title FROM 'needs (level-[12]) approval$'), 'level-1') AS ask
            FROM mine WHERE tag = 'document_cancel' AND title LIKE '%— cancellation needs %approval') m
    JOIN LATERAL (SELECT r.* FROM scm.document_cancel_requests r
           WHERE r.doc_number = m.no AND CASE WHEN m.p3 <> '' THEN r.id::text = m.p3 ELSE r.requested_at <= m.sent + interval '1 minute' END
           ORDER BY r.requested_at DESC LIMIT 1) d ON true
  UNION ALL
  SELECT m.id, 'backdate', d.id::text, d.company_id::int, d.id::text, d.so_doc_no,
         CASE d.status WHEN 'REQUESTED' THEN 'waiting' ELSE lower(d.status) END,
         CASE WHEN d.status = 'WITHDRAWN' THEN NULL ELSE d.decided_by::int END,
         CASE WHEN d.status = 'WITHDRAWN' THEN NULL ELSE d.decided_by_name END, COALESCE(d.decided_at, d.updated_at)
    FROM mine m
    JOIN LATERAL (SELECT r.* FROM scm.so_payment_backdate_requests r
           WHERE r.so_doc_no = substring(m.title FROM '^(.+) — backdated payment needs approval$')
             AND CASE WHEN m.p3 <> '' THEN r.id::text = m.p3 ELSE r.requested_at <= m.sent + interval '1 minute' END
           ORDER BY r.requested_at DESC LIMIT 1) d ON true
   WHERE m.tag = 'payment_backdate'
  UNION ALL
  SELECT m.id, 'product', m.title, d.company_id::int, d.id::text, d.request_no,
         CASE WHEN d.status = 'REQUESTED' THEN 'waiting' WHEN d.status IN ('REJECTED', 'WITHDRAWN') THEN lower(d.status) ELSE 'approved' END,
         NULL::int, CASE WHEN d.status = 'WITHDRAWN' THEN NULL ELSE d.decided_by END, COALESCE(d.decided_at, d.updated_at)
    FROM mine m
    JOIN scm.product_requests d ON d.request_no = substring(m.title FROM '^(.+) — product request needs approval$')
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
)
SELECT f.nid, f.kind, f.dupe, f.co, f.doc, f.no, f.state, f.uid, COALESCE(f.who, u.name) AS who,
       to_char(f.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at
  FROM facts f
  JOIN mine m ON m.id = f.nid
  LEFT JOIN public.users u ON u.id = f.uid
 WHERE (f.state = 'waiting' OR m.expires_at IS NULL OR m.expires_at > ?2::text OR f.at > (?3::text)::timestamptz)${companySql}
 ORDER BY m.sent DESC, f.nid
 LIMIT ${MAX_NOTICES}`;

/** The reader's approval notices, newest first. */
export async function loadNoticeFacts(db: FactDb, userId: number, now: number, companySql: string): Promise<NoticeFact[]> {
  const res = await db
    .prepare(noticeFactsSql(companySql))
    .bind(String(userId), new Date(now).toISOString(), new Date(now - KEEP_DECIDED_DAYS * 86_400_000).toISOString())
    .all<NoticeFact>();
  return res.results ?? [];
}

const sameName = (a: string | null, b: string | null) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

export type SettledNotices = {
  approvals: Map<string, NoticeApproval>;
  /** An older notice about the same document and step: only the newest is shown. */
  repeated: Set<string>;
};

/** `facts` newest first. A step decided by the reader is `byMe`; tables that keep only a name are matched on it. */
export function settleNotices(facts: NoticeFact[], reader: { id: number; name: string | null }): SettledNotices {
  const approvals = new Map<string, NoticeApproval>();
  const repeated = new Set<string>();
  const seen = new Set<string>();
  for (const f of facts) {
    const key = `${f.kind}:${f.co}:${f.dupe}`;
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
      companyId: Number(f.co),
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
