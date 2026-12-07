
/* eslint-disable @typescript-eslint/no-explicit-any -- the untyped supabase-js client this SCM tree passes around (see companyScope.ts header). */
import { chunkIn } from './paginate-all';
import { deferMrpSnapshotRefresh } from './mrp-snapshot';
import { markIdempotencyNoWrite } from '../../middleware/idempotency';

const PO_NOT_SUPPLY = new Set(['CANCELLED', 'DRAFT']);

export type PoLineSince = { so_item_id: string | null; created_at: string | null; po: { status: string | null } | null };

/** The picked SO line ids that already have supply the plan did not count:
 *  a PO line created after `planAsOf` on a PO that MRP treats as supply. */
export function soLinesOrderedSincePlan(lines: readonly PoLineSince[], planAsOfMs: number): string[] {
  const out = new Set<string>();
  for (const l of lines) {
    if (!l.so_item_id || !l.created_at) continue;
    const status = String(l.po?.status ?? '').toUpperCase();
    if (!status || PO_NOT_SUPPLY.has(status)) continue;
    const at = Date.parse(l.created_at);
    if (Number.isFinite(at) && at > planAsOfMs) out.add(l.so_item_id);
  }
  return [...out];
}

/** Parse the page's plan timestamp. null = absent or unreadable: the caller then
 *  skips the check, so an older page or a headless caller keeps working. */
export function parsePlanAsOf(raw: unknown): number | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/** Read the PO lines on these SO lines created after the plan, in one company. */
export async function loadSoLinesOrderedSincePlan(
  sb: any,
  companyId: number,
  soItemIds: readonly string[],
  planAsOfMs: number,
): Promise<string[]> {
  const ids = [...new Set(soItemIds)];
  if (ids.length === 0) return [];
  const since = new Date(planAsOfMs).toISOString();
  const { data, error } = await chunkIn<PoLineSince>(
    ids,
    (batch, from, to) => sb
      .from('purchase_order_items')
      .select('so_item_id, created_at, po:purchase_orders!inner(status)')
      .eq('company_id', companyId)
      .in('so_item_id', batch)
      .gt('created_at', since)
      .order('id')
      .range(from, to),
  );
  if (error) throw new Error(`mrp_plan_freshness_read_failed: ${error.message}`);
  return soLinesOrderedSincePlan(data, planAsOfMs);
}

export type PlanRefusal = { body: Record<string, unknown>; status: 409 | 503 };

/** The convert's refusal when the plan the operator is looking at is stale, else
 *  null. `planAsOfRaw` null (not an MRP convert, or no timestamp sent) skips the
 *  check. Runs before any write, which settleFromSosForMrp relies on. */
export async function mrpPlanStaleRefusal(
  sb: any,
  companyId: number | null,
  soItemIds: readonly string[],
  planAsOfRaw: unknown,
): Promise<PlanRefusal | null> {
  const planAsOfMs = parsePlanAsOf(planAsOfRaw);
  if (planAsOfMs === null || companyId === null) return null;
  let since: string[];
  try {
    since = await loadSoLinesOrderedSincePlan(sb, companyId, soItemIds, planAsOfMs);
  } catch (e) {
    return { body: { error: 'mrp_plan_check_failed', reason: String((e as Error).message) }, status: 503 };
  }
  if (since.length === 0) return null;
  return {
    body: {
      error: 'mrp_plan_stale',
      reason: 'A PO was raised on some of these Sales Order lines after this MRP plan was calculated. Regenerate the plan and check what is still short.',
      soItemIds: since,
    },
    status: 409,
  };
}

/** The POST /from-sos refusals the core returns before its first write. */
export const FROM_SOS_NO_WRITE_REFUSALS: ReadonlySet<string> = new Set([
  'mrp_plan_stale',
  'mrp_plan_check_failed',
  'so_has_po',
  'so_line_cancelled',
  'qty_exceeds_remaining',
  'so_not_orderable',
  'missing_bindings',
  'sofa_set_supplier_split',
  'sofa_set_suppliers_unconfirmed',
  'po_not_editable',
  'supplier_mismatch',
]);

/** POST /from-sos after the core has answered. New POs move MRP supply, so the
 *  stored plan is refreshed now, as cancel and reopen do. A refusal that wrote
 *  nothing has its idempotency claim released: the page keeps its key on an
 *  error, and the stored refusal would otherwise reject the next Proceed with
 *  different lines as a reused key. */
export function settleFromSosForMrp(
  c: any,
  companyId: number | null,
  out: { status: number; body: Record<string, unknown> },
): void {
  if (out.status === 201 && Number(out.body.total ?? 0) > 0 && companyId !== null) {
    deferMrpSnapshotRefresh(c, c.get('supabase'), companyId, 'po-from-sos');
  }
  if (out.status >= 400 && typeof out.body.error === 'string' && FROM_SOS_NO_WRITE_REFUSALS.has(out.body.error)) {
    markIdempotencyNoWrite(c);
  }
  const line = fromSosOutcomeLog(out);
  if (line) console.warn(line);
}

const logList = (v: unknown): string =>
  Array.isArray(v) ? v.slice(0, 10).map((x) => String(x)).join(',') : '';

/** The log line for a POST /from-sos that created no PO, else null: the refusal
 *  code with the PO numbers, Sales Order or item codes it named, or the dropped
 *  buckets of a 201 that created nothing. */
export function fromSosOutcomeLog(out: { status: number; body: Record<string, unknown> }): string | null {
  const body = out.body;
  if (out.status >= 400) {
    const parts = [`[po-from-sos] refused ${out.status} ${typeof body.error === 'string' ? body.error : 'unknown'}`];
    if (logList(body.poNumbers)) parts.push(`pos=${logList(body.poNumbers)}`);
    if (typeof body.soDocNo === 'string') parts.push(`so=${body.soDocNo}`);
    if (logList(body.itemCodes)) parts.push(`items=${logList(body.itemCodes)}`);
    if (Array.isArray(body.soItemIds)) parts.push(`lines=${body.soItemIds.length}`);
    return parts.join(' ');
  }
  if (out.status === 201 && Number(body.total ?? 0) === 0) {
    const dropped = Array.isArray(body.dropped)
      ? body.dropped.slice(0, 10).map((d) => String((d as { reason?: unknown }).reason ?? '')).join(',')
      : '';
    return `[po-from-sos] created 0${dropped ? ` dropped=${dropped}` : ''}`;
  }
  return null;
}
