/* Lines of many sales orders in one read, for 2990's commission report.
   The report needs every order's lines to count KPI units, and read them one
   GET /:docNo/items per order: 234 orders took 1,170 queries and 25 seconds
   (owner 2026-12-10 「加载很慢」). This read applies the same company scope,
   sales scope and finance gate as that route, and leaves out its stock and
   delivery figures, which the report does not use. */

import { chunkIn } from './paginate-all';
import { soOwnedInScope, type SoOwnership } from './salesScope';

export const SO_LINES_BATCH_MAX = 200;

type Row = Record<string, unknown>;

/** The route's own guards: the caller's company predicate (scopeToCompany),
 *  their sales scope (null = sees every order) and the finance gate that strips
 *  the cost columns a reader without finance access may not see. */
export interface SoLinesBatchDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM PostgREST client is untyped throughout the SO routes.
  sb: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same untyped builder, passed through companyScope.
  inCompany: (q: any) => any;
  scopeIds: () => Promise<string[] | null>;
  gate: (items: Row[]) => void;
}

export type SoLinesBatchResult =
  | { ok: true; lines: Record<string, Row[]> }
  | { ok: false; status: 400 | 500; body: { error: string; reason?: string; max?: number } };

export const parseDocNos = (raw: string | undefined | null): string[] =>
  [...new Set(String(raw ?? '').split(',').map((s) => s.trim()).filter(Boolean))];

type Header = SoOwnership & { doc_no: string; open_to_all?: boolean | null };

const visibleTo = (scopeIds: string[] | null, h: Header): boolean =>
  h.open_to_all === true || scopeIds === null || soOwnedInScope(scopeIds, h);

/**
 * Lines of `docNos`, keyed by doc_no. An order the caller may not read, or
 * that does not exist, is left out of the answer; the caller treats a missing
 * order as a failed read, never as an order with no lines. Visibility is
 * soDocOutOfScope's rule with the sales scope read once. A truncated line read
 * is an error, not a short answer: it would under-count KPI units and look
 * like a smaller payout.
 */
export async function readSoLinesBatch(
  deps: SoLinesBatchDeps,
  docNos: string[],
  itemColumns: string,
): Promise<SoLinesBatchResult> {
  if (docNos.length === 0) return { ok: false, status: 400, body: { error: 'doc_nos_required' } };
  if (docNos.length > SO_LINES_BATCH_MAX) {
    return { ok: false, status: 400, body: { error: 'too_many_doc_nos', max: SO_LINES_BATCH_MAX } };
  }
  const { sb, inCompany } = deps;

  const heads = await chunkIn<Header>(docNos, (batch, from, to) =>
    inCompany(sb.from('mfg_sales_orders').select('doc_no, salesperson_id, access_staff_ids, open_to_all').in('doc_no', batch))
      .order('doc_no').range(from, to));
  if (heads.error) return { ok: false, status: 500, body: { error: 'load_failed', reason: heads.error.message } };

  const scopeIds = await deps.scopeIds();
  const visible = heads.data.filter((h) => visibleTo(scopeIds, h)).map((h) => h.doc_no);
  if (visible.length === 0) return { ok: true, lines: {} };
  const lines = new Map<string, Row[]>(visible.map((d) => [d, []]));

  const items = await chunkIn<Row>(visible, (batch, from, to) =>
    inCompany(sb.from('mfg_sales_order_items').select(itemColumns).in('doc_no', batch))
      .order('doc_no').order('line_no', { ascending: true, nullsFirst: false }).order('id')
      .range(from, to));
  if (items.error) return { ok: false, status: 500, body: { error: 'so_lines_load_failed', reason: items.error.message } };
  if (items.truncated) return { ok: false, status: 500, body: { error: 'so_lines_truncated' } };

  for (const it of items.data) lines.get(String(it.doc_no ?? ''))?.push(it);
  deps.gate(items.data);
  return { ok: true, lines: Object.fromEntries(lines) };
}
