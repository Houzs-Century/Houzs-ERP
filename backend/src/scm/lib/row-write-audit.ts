import { scopeToCompany, type CompanyScopeCtx } from './companyScope';
import { recordEntityAudit, type AuditAction, type AuditActor, type EntityType, type FieldChange } from './entity-audit';

type Row = Record<string, unknown>;
type Ctx = CompanyScopeCtx & { req: { param(k: string): string | undefined } };

/** Which row a write touches, and how its history is keyed. */
export type RowAuditSpec = {
  table: string;
  entityType: EntityType;
  docNoColumn: string;
  ignore: readonly string[];
};

const ALWAYS_IGNORED = new Set(['updated_at', 'created_at', 'version']);

/** The fields that differ between two reads of one row, old -> new. Pure. */
export function rowChanges(before: Row | null, after: Row, ignore: readonly string[]): FieldChange[] {
  const skip = new Set([...ALWAYS_IGNORED, ...ignore]);
  const out: FieldChange[] = [];
  for (const key of Object.keys(after)) {
    if (skip.has(key)) continue;
    const from = before ? before[key] ?? null : null;
    const to = after[key] ?? null;
    if (JSON.stringify(from) !== JSON.stringify(to)) out.push({ field: key, from, to });
  }
  return out;
}

/** One row, within the caller's company, or null. */
export async function readAuditRow(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every route helper
  sb: any,
  c: CompanyScopeCtx,
  table: string,
  id: string,
): Promise<Row | null> {
  try {
    const { data, error } = await scopeToCompany(sb.from(table).select('*').eq('id', id), c).maybeSingle();
    return error || !data ? null : (data as Row);
  } catch {
    return null;
  }
}

async function writeRowAudit(c: Ctx, spec: RowAuditSpec, id: string, action: AuditAction, before: Row | null): Promise<void> {
  const sb = c.get('supabase');
  const after = await readAuditRow(sb, c, spec.table, id);
  if (!after) return;
  const changes = rowChanges(before, after, spec.ignore);
  if (before && changes.length === 0) return;
  await recordEntityAudit(sb, {
    entityType: spec.entityType,
    entityId: id,
    entityDocNo: (after[spec.docNoColumn] as string | null | undefined) ?? null,
    action,
    actor: (c.get('houzsUser') as AuditActor | undefined) ?? null,
    companyId: (after.company_id as number | null | undefined) ?? null,
    statusSnapshot: (after.status as string | null | undefined) ?? null,
    fieldChanges: changes,
  });
}

/** Wrap a handler that changes an existing row (`:idParam`): read before, run, read after, record the difference. */
export function auditRowWrite(
  spec: RowAuditSpec,
  idParam: string,
  action: AuditAction,
  handler: (c: Ctx) => Promise<Response>,
): (c: Ctx) => Promise<Response> {
  return async (c) => {
    const id = c.req.param(idParam);
    const before = id ? await readAuditRow(c.get('supabase'), c, spec.table, id) : null;
    const res = await handler(c);
    if (id && before && res.status < 400) await writeRowAudit(c, spec, id, action, before);
    return res;
  };
}

/** Wrap a handler that creates a row and answers `{ <key>: { id } }`: record the new row as CREATE. */
export function auditRowCreate(
  spec: RowAuditSpec,
  responseKey: string,
  handler: (c: Ctx) => Promise<Response>,
): (c: Ctx) => Promise<Response> {
  return async (c) => {
    const res = await handler(c);
    if (res.status >= 400) return res;
    let id: string | null = null;
    try {
      const body = (await res.clone().json()) as Record<string, { id?: unknown } | undefined> | null;
      const made = body ? body[responseKey] : undefined;
      id = made?.id != null ? String(made.id) : null;
    } catch {
      id = null;
    }
    if (id) await writeRowAudit(c, spec, id, 'CREATE', null);
    return res;
  };
}
