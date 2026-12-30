import type { Env } from '../../types';

export type CourierStatus = 'BOOKED' | 'PACKED' | 'IN_TRANSIT' | 'DELIVERING' | 'DELIVERED' | 'PROBLEM' | 'CANCELLED';
export type ParcelStep = { status: CourierStatus; statusLabel: string; at: string };
/**
 * One parcel of `GET /internal/erp/parcel-steps` (Houzs-TMS contracts/tms-internal.openapi.json).
 * `trackingUrl` is the courier's own page of the parcel. A TMS that does not send it yet leaves it out.
 */
export type TmsParcel = {
  doId: string; courier: 'SPX' | null; trackingNo: string; status: CourierStatus | null; statusLabel: string | null; statusAt: string | null;
  bookedAt: string | null; expectedDelivery: { from: string; to: string } | null; steps: ParcelStep[]; trackingUrl?: string | null;
};

const MOST_DOS = 20;
const WAIT_MS = 5_000;

async function askOnce(tms: Fetcher, key: string, companyId: number, doIds: readonly string[]): Promise<TmsParcel[]> {
  const res = await tms.fetch(`http://tms.internal/internal/erp/parcel-steps?ids=${doIds.join(',')}`, {
    headers: { Authorization: `Bearer ${key}`, 'X-Company-Id': String(companyId) },
    signal: AbortSignal.timeout(WAIT_MS),
  });
  if (!res.ok) throw new Error(`the TMS answered ${res.status}`);
  const { parcels } = await res.json<{ parcels?: TmsParcel[] }>();
  if (!Array.isArray(parcels)) throw new Error('the TMS answered without parcels');
  return parcels;
}

/**
 * The courier steps of these DOs, by DO id. A DO the TMS has no parcel for is left out. Null when the TMS could not be
 * asked or did not answer: the page then shows what the ERP knows by itself.
 */
export async function readParcelSteps(env: Env, companyId: number, doIds: readonly string[]): Promise<Map<string, TmsParcel> | null> {
  const { TMS: tms, ERP_SERVICE_TOKEN: key } = env;
  if (!tms || !key) return null;
  const batches = Array.from({ length: Math.ceil(doIds.length / MOST_DOS) }, (_, i) => doIds.slice(i * MOST_DOS, (i + 1) * MOST_DOS));
  try {
    const answers = await Promise.all(batches.map((ids) => askOnce(tms, key, companyId, ids)));
    return new Map(answers.flat().map((p) => [p.doId, p]));
  } catch (e) {
    console.error('[tms-parcel-steps] no steps from the TMS:', e instanceof Error ? e.message : e);
    return null;
  }
}
