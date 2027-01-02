import { activeCompanyId, allowedCompanyIds, scopeToAllowedCompanies, scopeToCompanyIdOrOpen, type CompanyScopeCtx } from './companyScope';
import { podPhotoKeysOf } from './do-pod-attempts';
import { compactChanges, fieldChange, recordEntityAudit, type AuditActor } from './entity-audit';

/** What a delivery order's status history needs, read before and after a status write. */
export type DoStatusAuditRow = {
  status: string | null;
  doNumber: string | null;
  companyId: number | null;
  driverName: string | null;
  podPhotos: number;
  deliveredOn: string | null;
};

/** Who moved it, for a caller that is not a signed-in person (the public QR scan sets these on its context). */
export type DoStatusAuditCaller = { actor: AuditActor | null; source: string };

type Ctx = CompanyScopeCtx & { req: { param(k: string): string | undefined } };

/**
 * The person (or the scan) behind this status write: `auditActor` / `auditSource` when the caller set them,
 * else the signed-in Houzs user from the web.
 */
export function doStatusAuditCaller(c: CompanyScopeCtx): DoStatusAuditCaller {
  const override = c.get('auditActor') as AuditActor | undefined;
  const source = (c.get('auditSource') as string | undefined) ?? 'web';
  return { actor: override ?? (c.get('houzsUser') as AuditActor | undefined) ?? null, source };
}

/** The delivery order's status, POD count and delivered day, within the caller's companies. Null when it cannot be read. */
export async function readDoForStatusAudit(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every route helper
  sb: any,
  c: CompanyScopeCtx,
  doId: string,
): Promise<DoStatusAuditRow | null> {
  try {
    const base = sb.from('delivery_orders').select('status, do_number, company_id, driver_name, pod_r2_key, pod_photo_keys, customer_delivered_date').eq('id', doId);
    const q = allowedCompanyIds(c) !== undefined ? scopeToAllowedCompanies(base, c) : scopeToCompanyIdOrOpen(base, activeCompanyId(c));
    const { data, error } = await q.maybeSingle();
    if (error || !data) return null;
    const r = data as { status: string | null; do_number: string | null; company_id: number | null; driver_name: string | null; pod_r2_key: string | null; pod_photo_keys: unknown; customer_delivered_date?: string | null };
    return {
      status: r.status ?? null,
      doNumber: r.do_number ?? null,
      companyId: r.company_id ?? null,
      driverName: r.driver_name ?? null,
      podPhotos: podPhotoKeysOf(r).length,
      deliveredOn: r.customer_delivered_date ?? null,
    };
  } catch {
    return null;
  }
}

/** One history row when the status moved: status from -> to, and the POD photo count and the delivered day when they
 *  changed with it (the day may be one the office gave, not the day of the press). */
export async function recordDoStatusAudit(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client
  sb: any,
  doId: string,
  before: DoStatusAuditRow,
  after: DoStatusAuditRow,
  caller: DoStatusAuditCaller,
): Promise<boolean> {
  if ((before.status ?? '') === (after.status ?? '')) return false;
  const viaScan = caller.source === 'qr-scan';
  await recordEntityAudit(sb, {
    entityType: 'DELIVERY_ORDER',
    entityId: doId,
    entityDocNo: after.doNumber ?? before.doNumber,
    action: 'UPDATE',
    actor: caller.actor,
    companyId: after.companyId ?? before.companyId,
    statusSnapshot: after.status,
    source: caller.source,
    note: viaScan && after.driverName ? `Driver on the delivery order: ${after.driverName}` : undefined,
    fieldChanges: compactChanges([
      fieldChange('status', before.status, after.status),
      fieldChange('podPhotoCount', before.podPhotos, after.podPhotos),
      fieldChange('customerDeliveredDate', before.deliveredOn, after.deliveredOn),
    ]),
  });
  return true;
}

/**
 * Run the status writer, then record what it changed. Every door that moves a delivery order's status goes through
 * patchDeliveryOrderStatusHandler (the office PATCH, the list's right-click, the public QR scan, the delivery-problem
 * action), so wrapping it here logs all of them.
 */
export async function withDoStatusAudit(c: Ctx, write: () => Promise<Response | undefined>): Promise<Response | undefined> {
  const id = c.req.param('id');
  const sb = c.get('supabase');
  const before = id ? await readDoForStatusAudit(sb, c, id) : null;
  const res = await write();
  if (!id || !before || !res || res.status >= 400) return res;
  const after = await readDoForStatusAudit(sb, c, id);
  if (after) await recordDoStatusAudit(sb, id, before, after, doStatusAuditCaller(c));
  return res;
}
