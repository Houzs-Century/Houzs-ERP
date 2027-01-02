import { readAll } from './paginate-all';
import type { MiddlewareHandler } from 'hono';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  recordEntityAudit, assertAuditWritable, auditUnavailableBody,
  type AuditAction, type EntityType, type FieldChange,
} from './entity-audit';
import { scopeToCompany, activeCompanyId, type CompanyScopeCtx } from './companyScope';

/**
 * The History trail for the six consignment documents (owner 2026-12-05: the
 * consignment module must behave like SO / PO / GRN / DO). One middleware per
 * router records every successful write, so a handler added later is covered
 * without remembering to call recordEntityAudit. The header and its lines are
 * read before and after the write; the trail stores what actually moved.
 */
export type ConsignmentAuditSpec = {
  entityType: EntityType;
  mount: string;
  table: string;
  keyCol: string;
  docNoCol: string;
  itemsTable: string;
  itemsFk: string;
  itemsFkFromHeader: string;
};

export const CONSIGNMENT_AUDIT_SPECS = {
  CONSIGNMENT_ORDER: { entityType: 'CONSIGNMENT_ORDER', mount: 'consignment-orders', table: 'consignment_sales_orders', keyCol: 'doc_no', docNoCol: 'doc_no', itemsTable: 'consignment_sales_order_items', itemsFk: 'doc_no', itemsFkFromHeader: 'doc_no' },
  CONSIGNMENT_NOTE: { entityType: 'CONSIGNMENT_NOTE', mount: 'consignment-notes', table: 'consignment_delivery_orders', keyCol: 'id', docNoCol: 'do_number', itemsTable: 'consignment_delivery_order_items', itemsFk: 'consignment_delivery_order_id', itemsFkFromHeader: 'id' },
  CONSIGNMENT_RETURN: { entityType: 'CONSIGNMENT_RETURN', mount: 'consignment-returns', table: 'consignment_delivery_returns', keyCol: 'id', docNoCol: 'return_number', itemsTable: 'consignment_delivery_return_items', itemsFk: 'consignment_delivery_return_id', itemsFkFromHeader: 'id' },
  PC_ORDER: { entityType: 'PC_ORDER', mount: 'purchase-consignment-orders', table: 'purchase_consignment_orders', keyCol: 'id', docNoCol: 'pc_number', itemsTable: 'purchase_consignment_order_items', itemsFk: 'purchase_consignment_order_id', itemsFkFromHeader: 'id' },
  PC_RECEIVE: { entityType: 'PC_RECEIVE', mount: 'purchase-consignment-receives', table: 'purchase_consignment_receives', keyCol: 'id', docNoCol: 'receive_number', itemsTable: 'purchase_consignment_receive_items', itemsFk: 'pc_receive_id', itemsFkFromHeader: 'id' },
  PC_RETURN: { entityType: 'PC_RETURN', mount: 'purchase-consignment-returns', table: 'purchase_consignment_returns', keyCol: 'id', docNoCol: 'return_number', itemsTable: 'purchase_consignment_return_items', itemsFk: 'purchase_consignment_return_id', itemsFkFromHeader: 'id' },
} as const satisfies Record<string, ConsignmentAuditSpec>;

export type ConsignmentWrite =
  | { kind: 'create' }
  | { kind: 'header'; key: string; action: AuditAction | 'STATUS' }
  | { kind: 'lines'; key: string; note: string | null }
  | { kind: 'payment'; key: string; note: string };

/** Which write a request is, from its method and the path below the mount. Null = not recorded. */
export function classifyConsignmentWrite(method: string, segs: string[]): ConsignmentWrite | null {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return null;
  if (m === 'POST' && (segs.length === 0 || (segs.length === 1 && segs[0]!.startsWith('from-')))) return { kind: 'create' };
  const [key, sub, , leaf] = segs;
  if (!key) return null;
  if (segs.length === 1 && m === 'PATCH') return { kind: 'header', key, action: 'UPDATE' };
  if (segs.length === 2 && m === 'PATCH') {
    if (sub === 'cancel') return { kind: 'header', key, action: 'CANCEL' };
    if (sub === 'post') return { kind: 'header', key, action: 'POST' };
    if (sub === 'status') return { kind: 'header', key, action: 'STATUS' };
    if (sub === 'complete') return { kind: 'header', key, action: 'UPDATE' };
    return null;
  }
  if (sub === 'items') {
    if (leaf === 'photos') return { kind: 'lines', key, note: m === 'DELETE' ? 'Line photo removed' : 'Line photo added' };
    if (leaf === 'override') return { kind: 'lines', key, note: 'Line price overridden' };
    return { kind: 'lines', key, note: null };
  }
  if (sub === 'payments') return { kind: 'payment', key, note: m === 'DELETE' ? 'Payment removed' : 'Payment recorded' };
  return null;
}

const IGNORED = new Set([
  'id', 'company_id', 'created_at', 'updated_at', 'created_by', 'updated_by',
  'signature_b64', 'version', 'row_version',
]);

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Every column whose value moved, snake_case, exactly as stored. */
export function diffRows(before: Record<string, unknown> | null, after: Record<string, unknown> | null, skip: ReadonlySet<string> = IGNORED): FieldChange[] {
  if (!before || !after) return [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const out: FieldChange[] = [];
  for (const k of keys) {
    if (skip.has(k)) continue;
    if (!same(before[k], after[k])) out.push({ field: k, from: before[k] ?? null, to: after[k] ?? null });
  }
  return out;
}

type Row = Record<string, unknown> & { id?: unknown; item_code?: unknown };

/** Lines added, removed and changed, each field named "<item code> · <column>". */
export function diffLines(before: Row[], after: Row[], skipFk: string): { changes: FieldChange[]; note: string | null } {
  const skip = new Set([...IGNORED, skipFk]);
  const prev = new Map(before.map((r) => [String(r.id), r]));
  const next = new Map(after.map((r) => [String(r.id), r]));
  const code = (r: Row) => String(r.item_code ?? '').trim() || 'line';
  const added = [...next.keys()].filter((k) => !prev.has(k)).map((k) => code(next.get(k)!));
  const removed = [...prev.keys()].filter((k) => !next.has(k)).map((k) => code(prev.get(k)!));
  const changes: FieldChange[] = [];
  for (const [k, a] of next) {
    const b = prev.get(k);
    if (!b) continue;
    for (const ch of diffRows(b, a, skip)) changes.push({ ...ch, field: `${code(a)} · ${ch.field}` });
  }
  const parts = [
    added.length ? `Line added: ${added.join(', ')}` : null,
    removed.length ? `Line removed: ${removed.join(', ')}` : null,
  ].filter(Boolean);
  return { changes, note: parts.length ? parts.join('. ') : null };
}

/** Context key a handler sets to put its own words (a cancel reason) on the History row. */
export const CONSIGNMENT_AUDIT_NOTE = 'consignmentAuditNote';

type Ctx = CompanyScopeCtx & { get(key: 'supabase'): SupabaseClient; get(key: 'houzsUser'): unknown; get(key: typeof CONSIGNMENT_AUDIT_NOTE): unknown };

async function readHeader(sb: SupabaseClient, c: Ctx, spec: ConsignmentAuditSpec, key: string): Promise<{ row: Record<string, unknown> | null; failed: boolean }> {
  const { data, error } = await scopeToCompany(sb.from(spec.table).select('*').eq(spec.keyCol, key), c).maybeSingle();
  if (error) return { row: null, failed: true };
  return { row: (data as Record<string, unknown> | null) ?? null, failed: false };
}

async function readLines(sb: SupabaseClient, c: Ctx, spec: ConsignmentAuditSpec, fkValue: unknown): Promise<Row[] | null> {
  if (fkValue == null) return [];
  const { data, error } = await readAll((from, to) => scopeToCompany(sb.from(spec.itemsTable).select('*').eq(spec.itemsFk, fkValue), c).order('id').range(from, to));
  return error ? null : (data as Row[]);
}

function segmentsBelow(path: string, mount: string): string[] {
  const parts = path.split('/').filter(Boolean);
  const at = parts.lastIndexOf(mount);
  return at < 0 ? [] : parts.slice(at + 1).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
}

function createdKey(body: Record<string, unknown> | null, spec: ConsignmentAuditSpec): string | null {
  if (!body) return null;
  const v = spec.keyCol === 'doc_no' ? body.docNo : body.id;
  return typeof v === 'string' && v ? v : null;
}

export function consignmentAudit(spec: ConsignmentAuditSpec): MiddlewareHandler {
  return async (c, next) => {
    const write = classifyConsignmentWrite(c.req.method, segmentsBelow(c.req.path, spec.mount));
    if (!write) return next();
    const ctx = c as unknown as Ctx;
    const sb = ctx.get('supabase');
    const companyId = activeCompanyId(ctx) ?? null;
    const key = write.kind === 'create' ? null : write.key;
    const action: AuditAction = write.kind === 'create' ? 'CREATE'
      : write.kind === 'header' && write.action !== 'STATUS' ? write.action : 'UPDATE';

    const pf = await assertAuditWritable(sb, { entityType: spec.entityType, entityId: key, action, companyId });
    if (!pf.ok) return c.json(auditUnavailableBody(), 409);

    const read = key ? await readHeader(sb, ctx, spec, key) : { row: null, failed: false };
    if (read.failed) return c.json(auditUnavailableBody(), 409);
    const before = read.row;
    const linesBefore = before && write.kind === 'lines' ? await readLines(sb, ctx, spec, before[spec.itemsFkFromHeader]) : null;

    await next();
    if (c.res.status < 200 || c.res.status >= 300) return;
    if (key && !before) return;

    let body: Record<string, unknown> | null = null;
    if (write.kind === 'create') {
      try { body = (await c.res.clone().json()) as Record<string, unknown>; } catch { body = null; }
    }
    const docKey = key ?? createdKey(body, spec);
    if (!docKey) return;
    const afterRead = await readHeader(sb, ctx, spec, docKey);
    const after = afterRead.row ?? before ?? { [spec.keyCol]: docKey };
    const unreadable = afterRead.failed || !afterRead.row;

    let fieldChanges: FieldChange[] = [];
    let note: string | undefined;
    let finalAction = action;
    if (unreadable) {
      note = 'The change was saved, but the document could not be re-read to list what moved';
    } else if (write.kind === 'header') {
      fieldChanges = diffRows(before, after);
      const to = String(after.status ?? '').toUpperCase();
      if (write.action === 'STATUS' && to === 'CANCELLED') finalAction = 'CANCEL';
      if (fieldChanges.length === 0) return;
      const handlerNote = ctx.get(CONSIGNMENT_AUDIT_NOTE);
      if (typeof handlerNote === 'string' && handlerNote) note = handlerNote;
    } else if (write.kind === 'lines') {
      const linesAfter = linesBefore ? await readLines(sb, ctx, spec, after[spec.itemsFkFromHeader]) : null;
      const d = linesBefore && linesAfter ? diffLines(linesBefore, linesAfter, spec.itemsFk) : { changes: [], note: null };
      fieldChanges = [...d.changes, ...diffRows(before, after)];
      note = [write.note, d.note].filter(Boolean).join('. ') || undefined;
      if (fieldChanges.length === 0 && !note) return;
    } else if (write.kind === 'payment') {
      fieldChanges = diffRows(before, after);
      note = write.note;
    }

    await recordEntityAudit(sb, {
      entityType: spec.entityType,
      entityId: String(after[spec.keyCol] ?? docKey),
      entityDocNo: (after[spec.docNoCol] as string | null) ?? null,
      action: finalAction,
      actor: ctx.get('houzsUser') as { id?: number | null; name?: string | null; email?: string | null } | null,
      companyId,
      statusSnapshot: (after.status as string | null) ?? null,
      fieldChanges,
      note,
    });
  };
}
