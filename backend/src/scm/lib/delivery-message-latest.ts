import type { Sql } from 'postgres';

export type LatestDeliveryMessage = { success: boolean; http_code: number | null; created_at: string };

/** Newest delivery-planning send per order: one row per doc, not every log row (egress, 2026-12-02). */
export async function latestDeliveryMessageStatuses(sql: Sql, docNos: string[]): Promise<Record<string, LatestDeliveryMessage>> {
  if (!docNos.length) return {};
  const rows = await sql<Array<LatestDeliveryMessage & { doc_no: string }>>`
    SELECT DISTINCT ON (doc_no) doc_no, success, http_code, to_json(created_at) #>> '{}' AS created_at
      FROM scm.wa_message_log
     WHERE source = 'delivery-planning'
       AND doc_no IN (SELECT jsonb_array_elements_text(${JSON.stringify(docNos)}::text::jsonb))
     ORDER BY doc_no, created_at DESC, id`;
  return Object.fromEntries(rows.map(({ doc_no, ...status }) => [doc_no, status]));
}
