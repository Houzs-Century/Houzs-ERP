import { buildingKey } from '../../../../../shared/src/lib/fleet-day/building-key';
import { latestLiveDoId } from '../../../../../shared/src/lib/fleet-day/row-target';
import type { AssignedTrip } from './delivery-zones-queries';
import type { PlanningOrder } from './delivery-planning-queries';
import { warehouseLabel } from './warehouse-label';

/** One building. Each company keeps its own record of it, so `ids` can hold more than one; `id` is the first seen. */
export type PlanWarehouse = { id: string; ids: string[]; label: string; docNos: string[] };

/** `rows` are dated for the day and on no trip yet; `warehouses` are their orders by warehouse, the busiest first.
 *  `noDeliveryOrder` are planned too, but their run cannot be saved until each has a live delivery order, because
 *  a run's stop is a delivery order. `onLorry` counts the day's orders already on a run. */
export type DayPlanRows = {
  rows: PlanningOrder[];
  warehouses: PlanWarehouse[];
  noDeliveryOrder: ReadonlySet<string>;
  noWarehouse: string[];
  onLorry: number;
};

const uniq = (values: readonly string[]): string[] => [...new Set(values)].sort();

/** The sales-order deliveries a planner has dated for `date`, with what still stands in the way. */
export function dayPlanRows(orders: readonly PlanningOrder[], date: string): DayPlanRows {
  const day = orders.filter((o) => o.row_type === 'so' && o.delivery_state !== 'DELIVERED' && o.amended_delivery_date?.slice(0, 10) === date);
  const open = day.filter((o) => !o.trip_id && o.arrangement_stage !== 'TIME_ARRANGED');
  const hasDo = (o: PlanningOrder) => (o.split_part ? o.split_part === 'do' && !!o.row_do_id : latestLiveDoId(o) !== null);
  const rows = open.filter((o) => o.warehouse_id);
  const buildings = new Map<string, PlanningOrder[]>();
  for (const o of rows) {
    const key = buildingKey(o.warehouse_id ?? '', o.warehouse_name);
    buildings.set(key, [...(buildings.get(key) ?? []), o]);
  }
  const warehouses = [...buildings.values()].map((group): PlanWarehouse => ({
    id: group[0].warehouse_id ?? '',
    ids: uniq(group.map((o) => o.warehouse_id ?? '')),
    label: warehouseLabel({ code: group[0].warehouse_code, name: group[0].warehouse_name }) ?? group[0].warehouse_id ?? '',
    docNos: uniq(group.map((o) => o.so_doc_no)),
  }));
  return {
    rows,
    warehouses: warehouses.sort((a, b) => b.docNos.length - a.docNos.length || a.label.localeCompare(b.label)),
    noDeliveryOrder: new Set(rows.filter((o) => !hasDo(o)).map((o) => o.so_doc_no)),
    noWarehouse: uniq(open.filter((o) => !o.warehouse_id).map((o) => o.so_doc_no)),
    onLorry: uniq(day.filter((o) => !open.includes(o)).map((o) => o.so_doc_no)).length,
  };
}

/** Why this lorry, driver and stop order, in plain words. `lorryId` = the lorry now picked for the run. */
export function runReasons(t: AssignedTrip, lorryId: string | null): string[] {
  const route = [
    ...(t.sequence?.endsNextDay ? ['This run would end after midnight. Move some of its orders to another day. A time of 23:59 means that time or later.'] : []),
    ...(t.sequence ? ['Stops with an earlier time limit come first, then the nearest one. Distances and times are estimates.'] : []),
    ...(t.ungeocoded.length > 0 ? [`Address not found on the map, so these stops go last: ${t.ungeocoded.join(', ')}.`] : []),
  ];
  if (lorryId !== t.lorryId) return [`You changed the lorry. The suggestion was ${t.plate}. Check that yours can carry ${t.sets} set${t.sets === 1 ? '' : 's'}, and pick its driver.`, ...route];
  const room = t.ceilingSets == null ? '' : ` of the ${t.ceilingSets} it can carry`;
  return [
    `${t.plate} has no run that day and can go out. These orders fill ${t.sets} set${t.sets === 1 ? '' : 's'}${room}.`,
    t.driverName ? `${t.driverName} is this lorry's usual driver and is not on leave.` : `No driver suggested: ${t.driverNote ?? 'none is free'}. Pick one before you apply.`,
    ...route,
  ];
}
