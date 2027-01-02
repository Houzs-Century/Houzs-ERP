import type { FleetDocRow } from '../../../../shared/src/lib/fleet-day/lorry-cards';
import { USUAL_MAX_STOPS, type LorryRoom } from '../../../../shared/src/lib/fleet-day/lorry-room';
import { latestLiveDoId, rowPartOf } from '../../../../shared/src/lib/fleet-day/row-target';
import type { PlanningOrder } from '../../../../shared/src/lib/fleet-day/types';
import { ceilingsFor, DEFAULT_CAPACITY, type CapacityLayer } from './capacity-pack';
import { normalizeAddress } from './geocode';
import { deriveSetCount, type SetLine } from './set-count';
import { normalizePhone } from '../shared/phone';

/** Space and stops held for a supplier pickup, whose goods have no list (from the December 2026 runs, owner 2027-01-02). */
export const SUPPLIER_PICKUP_SETS = 4;
export const SUPPLIER_PICKUP_STOPS = 2;

const ONE_STOP_DP_JOBS = new Set(['DELIVERY', 'PICKUP', 'SERVICE']);

export type RoomLorryRow = {
  id: string;
  plate: string;
  max_sets?: number | null;
  max_stops?: number | null;
  capacity_layer?: CapacityLayer | null;
};

/** Where an order row's goods are read: its delivery order, what is on none yet, or the whole order. */
export type GoodsKey = `do:${string}` | `balance:${string}` | `so:${string}`;
export function goodsKeyOf(o: PlanningOrder): GoodsKey {
  const part = rowPartOf(o);
  if (part === 'BALANCE') return `balance:${o.so_doc_no}`;
  const doId = part ?? latestLiveDoId(o);
  return doId ? `do:${doId}` : `so:${o.so_doc_no}`;
}

function doorKeysOf(o: PlanningOrder): string[] {
  const address = normalizeAddress(`${o.address ?? ''} ${o.postcode ?? ''}`);
  const phone = normalizePhone(o.phone);
  const keys = [address && `a:${address}`, phone && o.postcode ? `p:${phone}:${o.postcode.trim()}` : ''].filter(Boolean);
  return keys.length > 0 ? keys : [`o:${o.company_code ?? ''}:${o.so_doc_no}`];
}

/** How many doors the orders go to: the same address, or the same phone in the same postcode (one customer's address is often typed two ways), is one door. PURE. */
export function countDoors(orders: readonly PlanningOrder[]): number {
  let doors: Set<string>[] = [];
  for (const o of orders) {
    const keys = doorKeysOf(o);
    const same = doors.filter((d) => keys.some((k) => d.has(k)));
    doors = [...doors.filter((d) => !same.includes(d)), new Set([...keys, ...same.flatMap((d) => [...d])])];
  }
  return doors.length;
}

/** One lorry's load on one day. Orders to one door are one stop; an order on two delivery orders is counted once. PURE. */
export function lorryRoomOf(
  lorry: RoomLorryRow,
  docs: readonly Pick<FleetDocRow, 'rowType' | 'order'>[],
  goods: ReadonlyMap<GoodsKey, readonly SetLine[]>,
  offRoad: boolean,
): LorryRoom {
  const linesByOrder = new Map<string, SetLine[]>();
  let jobStops = 0, keptSets = 0, jobsWithoutItems = 0, otherWork = false;
  for (const { rowType, order } of docs) {
    if (rowType === 'so') {
      const key = `${order.company_code ?? ''}:${order.so_doc_no}`;
      linesByOrder.set(key, [...(linesByOrder.get(key) ?? []), ...(goods.get(goodsKeyOf(order)) ?? [])]);
    } else if (rowType === 'assr' || (rowType === 'dp' && ONE_STOP_DP_JOBS.has(order.dp_job_type ?? ''))) {
      jobStops += 1;
      jobsWithoutItems += 1;
    } else if (rowType === 'dp' && order.dp_job_type === 'SUPPLIER_PICKUP') {
      jobStops += SUPPLIER_PICKUP_STOPS;
      keptSets += SUPPLIER_PICKUP_SETS;
    } else {
      otherWork = true;
    }
  }
  const limit = ceilingsFor({ maxSets: lorry.max_sets ?? null, maxRevenueSen: null, layer: lorry.capacity_layer ?? 'SETS' }, DEFAULT_CAPACITY);
  return {
    lorryId: lorry.id,
    plate: lorry.plate,
    sets: [...linesByOrder.values()].reduce((n, lines) => n + deriveSetCount(lines).sets, 0) + keptSets,
    stops: countDoors(docs.filter((d) => d.rowType === 'so').map((d) => d.order)) + jobStops,
    maxSets: limit.sets,
    maxStops: lorry.max_stops ?? USUAL_MAX_STOPS,
    keptSets,
    jobsWithoutItems,
    otherWork,
    offRoad,
  };
}
