import { scopeToAllowedCompanies, scopeToCompanyIdOrOpen, type CompanyScopeCtx } from './companyScope';
import { podPhotoKeysOf } from './do-pod-attempts';
import { doHasArrived } from '../shared/do-shipped-states';
import { recordEntityAudit, type AuditActor } from './entity-audit';

export const MAX_DO_POD_PHOTOS = 40;

/** The DO's photos with the new ones after them, no key twice. Pure. */
export function mergePodPhotoKeys(had: string[], add: string[]): string[] {
  return [...had, ...add.filter((k, i) => !had.includes(k) && add.indexOf(k) === i)];
}

export type AppendDoPodResult =
  | { ok: true; found: false }
  | { ok: true; found: true; added: number; keys: string[] }
  | { ok: false; reason: string };

export async function appendDoPodPhotos(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every route helper
  sb: any,
  c: CompanyScopeCtx,
  doId: string,
  companyId: number | null,
  keys: string[],
): Promise<AppendDoPodResult> {
  const scoped = <Q>(q: Q): Q => scopeToCompanyIdOrOpen(scopeToAllowedCompanies(q, c), companyId);
  const { data, error } = await scoped(
    sb.from('delivery_orders').select('id, status, do_number, company_id, pod_r2_key, pod_photo_keys').eq('id', doId),
  ).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { ok: true, found: false };
  const row = data as { status: string | null; do_number?: string | null; company_id?: number | null; pod_r2_key: string | null; pod_photo_keys: unknown };
  const had = podPhotoKeysOf(row);
  const all = mergePodPhotoKeys(had, keys);
  if (all.length === had.length) return { ok: true, found: true, added: 0, keys: had };
  if (all.length > MAX_DO_POD_PHOTOS) return { ok: false, reason: `A delivery order keeps at most ${MAX_DO_POD_PHOTOS} POD photos.` };
  const patch: Record<string, unknown> = { pod_photo_keys: all, updated_at: new Date().toISOString() };
  if (doHasArrived(row.status) && !row.pod_r2_key) patch.pod_r2_key = all[0];
  const { error: upErr } = await scoped(sb.from('delivery_orders').update(patch).eq('id', doId));
  if (upErr) throw new Error(upErr.message);
  await recordEntityAudit(sb, {
    entityType: 'DELIVERY_ORDER', entityId: doId, entityDocNo: row.do_number ?? null, action: 'UPDATE',
    actor: (c.get('houzsUser') as AuditActor | undefined) ?? null, companyId: row.company_id ?? companyId,
    statusSnapshot: row.status, source: 'pod-photos', note: `POD photos added: ${all.length - had.length}`,
    fieldChanges: [{ field: 'podPhotoCount', from: had.length, to: all.length }],
  });
  return { ok: true, found: true, added: all.length - had.length, keys: all };
}
