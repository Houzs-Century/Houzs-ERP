import { todayMyt } from './my-time';
import type { PackLorry } from './capacity-pack';
import type { AssignDriver, AssignHelper, AssignLorry } from './fleet-assign';
import { loadDriverLeave, isDriverOnLeave, isHelperOnLeave } from './driver-availability';
import { loadAvailableLorries } from './fleet-availability';
import { normPlate } from './fleet-coerce';
import { sameBuilding } from './lorry-warehouses';

type Named = { id: string; name: string };
type LorryLink = { id: string; warehouse_ids: string[] | null; usual_driver_id: string | null; usual_helper_id: string | null };
type BusyTrip = { lorry_id: string | null; driver_id: string | null; helper_1_id: string | null; helper_2_id: string | null };

/** `lorries` = the warehouse's own lorries; one that cannot take a new run that day is not dispatchable and its
 *  `status` says why. `noDriver` = why a lorry has no driver suggested. `depotId` = the record of the depot's
 *  building that its lorries are linked to, so the run starts where they are kept. `drivers` and `helpers` = who may
 *  stand in for a lorry's own crew. `packLorries` = the only lorries to fill; null = every lorry of the warehouse. */
export type RunFleet = {
  lorries: AssignLorry[];
  drivers: AssignDriver[];
  helpers: AssignHelper[];
  packLorries: PackLorry[] | null;
  noDriver: Map<string, string>;
  depotId: string | null;
};

/** The own fleet as it stands on one future day: papers and workshop bookings on that day, runs already
 *  planned that day, and each lorry's own driver and helper unless on leave or already out. */
export async function loadDayFleet(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same loose client as the sibling fleet loaders
  sb: any,
  { date, depotWarehouseId }: { date: string; depotWarehouseId: string | null },
): Promise<{ ok: true; fleet: RunFleet } | { ok: false; reason: string }> {
  const [{ lorries: avail, error: fleetError }, linksR, tripsR, driversR, helpersR, buildingsR, leave] = await Promise.all([
    loadAvailableLorries(sb, { depotWarehouseId: null, today: date }),
    sb.from('lorries').select('id, warehouse_ids, usual_driver_id, usual_helper_id').eq('active', true).eq('is_internal', true),
    sb.from('trips').select('lorry_id, driver_id, helper_1_id, helper_2_id').eq('trip_date', date).neq('status', 'CANCELLED'),
    sb.from('drivers').select('id, name, vehicle').eq('active', true).eq('in_house', true),
    sb.from('helpers').select('id, name').eq('active', true),
    sb.from('warehouses').select('id, name'),
    loadDriverLeave(sb, { from: date, to: date }),
  ]);
  const links = (linksR.data ?? []) as LorryLink[];
  const failed = [linksR, tripsR, driversR, helpersR, buildingsR].find((r) => r.error)?.error.message ?? fleetError ?? leave.error;
  if (failed) return { ok: false, reason: failed };

  const depotRecords = depotWarehouseId ? sameBuilding(buildingsR.data ?? [])(depotWarehouseId) : [];
  const depotId = depotRecords.find((id) => links.some((l) => l.warehouse_ids?.includes(id))) ?? depotWarehouseId;
  const trips = (tripsR.data ?? []) as BusyTrip[];
  const busyLorries = new Set(trips.map((t) => t.lorry_id));
  const busyDrivers = new Set(trips.map((t) => t.driver_id));
  const busyHelpers = new Set(trips.flatMap((t) => [t.helper_1_id, t.helper_2_id]));
  const drivers = (driversR.data ?? []) as Array<Named & { vehicle: string | null }>;
  const helpers = (helpersR.data ?? []) as Named[];
  const linkOf = new Map(links.map((l) => [l.id, l]));

  const noDriver = new Map<string, string>();
  const lorries: AssignLorry[] = [];
  for (const l of avail) {
    const link = linkOf.get(l.id);
    const serves = link?.warehouse_ids ?? [];
    if (depotWarehouseId && serves.length > 0 && !serves.some((id) => depotRecords.includes(id))) continue;
    const busy = busyLorries.has(l.id);
    const driver = drivers.find((d) => d.id === link?.usual_driver_id) ?? drivers.find((d) => d.vehicle && normPlate(d.vehicle) === normPlate(l.plate));
    const away = !driver ? 'no own driver is set for this lorry'
      : isDriverOnLeave(leave.ranges, driver.id, date) ? `${driver.name} is on leave`
      : busyDrivers.has(driver.id) ? `${driver.name} is already on another lorry` : null;
    if (away) noDriver.set(l.id, away);
    const helper = helpers.find((h) => h.id === link?.usual_helper_id);
    const helperFree = helper && !busyHelpers.has(helper.id) && !isHelperOnLeave(leave.helperRanges, helper.id, date);
    lorries.push({
      id: l.id, plate: l.plate, maxSets: l.maxSets, maxRevenueSen: l.maxRevenueSen, layer: l.layer,
      dispatchable: l.dispatchable && !busy,
      status: busy ? 'Already has a run that day' : l.statusLabel,
      driverId: away || !driver ? null : driver.id,
      driverName: away || !driver ? null : driver.name,
      usualHelper: helperFree ? { id: helper.id, name: helper.name } : null,
    });
  }
  return { ok: true, fleet: { lorries, drivers: [], helpers: [], packLorries: lorries.filter((l) => l.dispatchable), noDriver, depotId } };
}

/** The own fleet as it stands today, any active driver or helper standing in. */
export async function loadTodayFleet(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same loose client as the sibling fleet loaders
  sb: any,
  depotWarehouseId: string | null,
): Promise<{ ok: true; fleet: RunFleet } | { ok: false; reason: string }> {
  const [avail, driversR, helpersR] = await Promise.all([
    loadAvailableLorries(sb, { depotWarehouseId, today: todayMyt() }),
    sb.from('drivers').select('id, name, vehicle').eq('active', true),
    sb.from('helpers').select('id, name').eq('active', true),
  ]);
  const failed = avail.error ?? driversR.error?.message ?? helpersR.error?.message;
  if (failed) return { ok: false, reason: failed };
  return {
    ok: true,
    fleet: {
      lorries: avail.lorries.map((l) => ({
        id: l.id, plate: l.plate, dispatchable: l.dispatchable, status: l.statusLabel,
        maxSets: l.maxSets, maxRevenueSen: l.maxRevenueSen, layer: l.layer,
        driverId: l.driverId, driverName: l.driverName, usualHelper: null,
      })),
      drivers: ((driversR.data ?? []) as Array<Named & { vehicle: string | null }>).map((d) => ({ id: d.id, name: d.name, vehiclePlate: d.vehicle })),
      helpers: (helpersR.data ?? []) as Named[],
      packLorries: null,
      noDriver: new Map(),
      depotId: depotWarehouseId,
    },
  };
}
