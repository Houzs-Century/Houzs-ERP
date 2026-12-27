import type { MiddlewareHandler } from 'hono';
import { scmAreaWritable } from '../middleware/area-guard';
import { resolveDeliveryScope } from './deliveryScope';
import type { Env, Variables } from '../env';

const PERSONAL: Record<'drivers' | 'helpers', readonly string[]> = {
  drivers: [
    'ic_number', 'license_no', 'license_expiry', 'address', 'emergency_contact_name', 'emergency_contact_phone',
    'icNumber', 'licenseNo', 'licenseExpiry', 'emergencyContactName', 'emergencyContactPhone',
  ],
  helpers: ['ic_number', 'icNumber'],
};

/** Someone limited to their own jobs does not change the roster: a save answers
 *  with the person's row, and the area guard alone admits a position the matrix
 *  does not decide. */
export const refuseOwnJobsRosterWrites: MiddlewareHandler<{ Bindings: Env; Variables: Variables }> = async (c, next) => {
  if (c.req.method === 'GET' || c.req.method === 'HEAD') return next();
  const scope = await resolveDeliveryScope(c.get('supabase'), c.get('houzsUser') ?? null);
  if (scope.mode !== 'all') {
    return c.json({ error: 'own_jobs_only', reason: 'Only the office can change driver and helper records.' }, 403);
  }
  return next();
};

/** One saved row, as `fleetRowsFor` would list it to this caller. */
export async function fleetRowFor(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every route helper
  sb: any,
  caller: Variables['houzsUser'] | null,
  table: 'drivers' | 'helpers',
  row: object,
): Promise<Record<string, unknown>> {
  const [out] = await fleetRowsFor(sb, caller, table, [row]);
  return out!;
}

/**
 * Driver / helper roster rows as this caller may read them. Someone who may
 * write scm.transportation.drivers and is not limited to their own jobs gets
 * every row whole; anyone else gets the personal fields on their own row only,
 * and `personal_hidden: true` on the rest so a screen does not call them
 * unrecorded. The crew snapshot of one delivery is not this roster: a
 * building's guard is given the IC of the crew on that job.
 */
export async function fleetRowsFor(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every route helper
  sb: any,
  caller: Variables['houzsUser'] | null,
  table: 'drivers' | 'helpers',
  rows: ReadonlyArray<object>,
): Promise<Array<Record<string, unknown>>> {
  const list = rows as ReadonlyArray<Record<string, unknown>>;
  if (scmAreaWritable(caller, 'scm.transportation.drivers') && (await resolveDeliveryScope(sb, caller)).mode === 'all') {
    return [...list];
  }
  const own = new Set<string>();
  const uid = Number(caller?.id);
  if (Number.isInteger(uid) && uid > 0) {
    // company-scope: unified fleet roster — only the ids linked to the caller's own login.
    const { data, error } = await sb.from(table).select('id').eq('user_id', uid);
    if (error) console.warn(`[fleet-personal-fields] own ${table} row lookup failed: ${String(error.message).slice(0, 160)}`);
    for (const r of (data ?? []) as Array<{ id: string }>) own.add(String(r.id));
  }
  return list.map((row) => {
    if (own.has(String(row.id))) return row;
    const out: Record<string, unknown> = { ...row, personal_hidden: true };
    for (const key of PERSONAL[table]) if (key in out) out[key] = null;
    return out;
  });
}
