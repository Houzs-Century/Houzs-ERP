import type { getSupabaseService } from '../../db/supabase';
import type { Env } from '../../types';
import { doHasArrived } from '../shared/do-shipped-states';
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';
import { doIdsOfSo, soNumbersOfDos } from './tms-do-so-membership';
import { readParcelSteps, type CourierStatus, type TmsParcel } from './tms-parcel-steps';

type Sb = ReturnType<typeof getSupabaseService>;
type DoRow = { id: string; do_number: string; status: string; so_doc_no: string | null; created_at: string; delivered_at: string | null };
type CourierRow = { id: string; courier_tracking_no: string | null; courier_status: CourierStatus | null; courier_status_at: string | null };
type LineRow = { id: string; delivery_order_id: string; so_item_id: string | null; item_code: string; description: string | null; qty: number };

/** `fromCourier` is false when the TMS gave no steps: the status is then the one saved on the DO. `otherSo` names the SO of a line that is not this SO's. */
export type SoParcel = Omit<TmsParcel, 'trackingNo' | 'trackingUrl' | 'status' | 'statusLabel'> & {
  doNumber: string;
  trackingNo: string | null;
  trackingUrl: string | null;
  status: CourierStatus;
  statusLabel: string;
  fromCourier: boolean;
  items: Array<{ name: string; qty: number; otherSo: string | null }>;
};

const broken = (r: { error: unknown; truncated: boolean }) => Boolean(r.error) || r.truncated;

const WORDS: Record<CourierStatus, string> = {
  BOOKED: 'Pending Pickup', PACKED: 'Packed', IN_TRANSIT: 'In Transit', DELIVERING: 'Delivering', DELIVERED: 'Delivered', PROBLEM: 'Problem', CANCELLED: 'Cancelled',
};

/** What the ERP's own database knows about a parcel: the courier's last status on the DO, else the DO's status. PURE. */
export function statusOfDo(d: Pick<DoRow, 'status' | 'delivered_at'>, courier: Pick<CourierRow, 'courier_status' | 'courier_status_at'> | undefined): Pick<SoParcel, 'status' | 'statusLabel' | 'statusAt'> {
  if (courier?.courier_status) return { status: courier.courier_status, statusLabel: WORDS[courier.courier_status], statusAt: courier.courier_status_at };
  if (doHasArrived(d.status)) return { status: 'DELIVERED', statusLabel: 'Delivered', statusAt: d.delivered_at };
  if (d.status === 'LOADED') return { status: 'BOOKED', statusLabel: 'Pending Pickup', statusAt: null };
  return { status: 'IN_TRANSIT', statusLabel: 'In Transit', statusAt: null };
}

/**
 * The SPX parcels of one SO for its "Delivery tracking" block: its postage DOs the courier has accepted, oldest first,
 * cancelled DOs left out, with the courier's steps from the TMS. Which DOs belong to the SO is `doIdsOfSo`, the rule the
 * TMS endpoints share. The courier_* columns are read only when there is a postage DO, as the TMS owns them. Throws when
 * the ERP's own reads fail.
 */
export async function readSoParcels(sb: Sb, env: Env, companyId: number, soDocNo: string): Promise<SoParcel[]> {
  const members = await doIdsOfSo(sb, companyId, soDocNo);
  if (!members.ok) throw new Error(members.message);
  const read = await chunkIn<DoRow>([...members.doIds], (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, status, so_doc_no, created_at, delivered_at'), companyId)
      .in('id', batch).eq('delivery_type', 'POSTAGE').not('status', 'in', '(DRAFT,CANCELLED)').order('id').range(from, to));
  if (broken(read)) throw new Error('Could not read the DOs');
  const dos = read.data.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.do_number.localeCompare(b.do_number));
  if (dos.length === 0) return [];
  const ids = dos.map((d) => d.id);

  const [courier, lines, steps] = await Promise.all([
    chunkIn<CourierRow>(ids, (batch, from, to) =>
      scopeToCompanyId(sb.from('delivery_orders').select('id, courier_tracking_no, courier_status, courier_status_at'), companyId).in('id', batch).order('id').range(from, to)),
    chunkIn<LineRow>(ids, (batch, from, to) =>
      scopeToCompanyId(sb.from('delivery_order_items').select('id, delivery_order_id, so_item_id, item_code, description, qty'), companyId)
        .in('delivery_order_id', batch).order('line_no', { ascending: true, nullsFirst: false }).order('id').range(from, to)),
    readParcelSteps(env, companyId, ids),
  ]);
  if (broken(courier) || broken(lines)) throw new Error('Could not read the parcels');
  const sos = await soNumbersOfDos(sb, companyId, dos, lines.data);
  if (!sos.ok) throw new Error(sos.message);
  const courierOf = new Map(courier.data.map((r) => [r.id, r]));

  return dos.map((d) => {
    const p = steps?.get(d.id);
    const known = p?.status ? { status: p.status, statusLabel: p.statusLabel ?? p.status, statusAt: p.statusAt } : statusOfDo(d, courierOf.get(d.id));
    return {
      doId: d.id, doNumber: d.do_number,
      courier: p?.courier ?? null, trackingNo: p?.trackingNo ?? courierOf.get(d.id)?.courier_tracking_no ?? null, trackingUrl: p?.trackingUrl ?? null, ...known,
      bookedAt: p?.bookedAt ?? null, expectedDelivery: p?.expectedDelivery ?? null, steps: p?.steps ?? [], fromCourier: p !== undefined,
      items: lines.data.filter((l) => l.delivery_order_id === d.id).map((l) => {
        const so = l.so_item_id === null ? null : sos.bySoItem.get(l.so_item_id) ?? null;
        return { name: l.description ?? l.item_code, qty: Number(l.qty), otherSo: so === soDocNo ? null : so };
      }),
    };
  });
}
