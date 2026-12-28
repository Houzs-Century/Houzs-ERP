import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { fmtDate } from '@2990s/shared';
import { Modal } from '../../vendor/scm/components/Modal';
import { DateField } from '../../vendor/scm/components/DateField';
import { SearchableSelect } from '../../vendor/scm/components/SearchableSelect';
import { Button } from '../../components/Button';
import { LoadFailed } from '../../components/LoadFailed';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { useHelpers } from '../../vendor/scm/lib/helpers-queries';
import type { DriverRow } from '../../vendor/scm/lib/drivers-queries';
import { useDayLocks, useDayPlan, useDriverLeave, type AssignedTrip } from '../../vendor/scm/lib/delivery-zones-queries';
import type { PlanningOrder, ScheduleDeliveryVars, useScheduleDelivery } from '../../vendor/scm/lib/delivery-planning-queries';
import { dayPlanRows, runReasons } from '../../vendor/scm/lib/next-day-plan';
import { soRowTarget } from '../../../../shared/src/lib/fleet-day/row-target';
import { todayIso } from '../../lib/tableHighlight';
import { AssignTripCard, type LorryOpt } from './delivery-propose-ui';
import { Segmented } from './reports/reportParts';

type Crew = { lorryId: string | null; driverId: string | null; helperId: string | null };

type RunStop = { ref: string; vars: ScheduleDeliveryVars };

type RunMissingStops = { date: string; plate: string; tripId: string; stops: RunStop[] };

const muted = { color: 'var(--fg-muted)', fontSize: 'var(--fs-13)' } as const;

const Left = ({ title, docs }: { title: string; docs: readonly string[] }) => (docs.length === 0 ? null : (
  <div style={{ fontSize: 'var(--fs-13)' }}>
    <strong>{title} ({docs.length})</strong>
    <div style={{ ...muted, overflowWrap: 'anywhere' }}>{docs.join(', ')}</div>
  </div>
));

/** Suggested lorry, crew and stop order for the sales orders dated for one day. Nothing is saved until a run
 *  is applied; applying goes through the same schedule save as the board. */
export function NextDayPlan({ date, onDate, onClose, orders, loaded, failed, sched, drivers, lorries }: {
  date: string;
  onDate: (date: string) => void;
  onClose: () => void;
  orders: readonly PlanningOrder[];
  loaded: boolean;
  failed: boolean;
  sched: ReturnType<typeof useScheduleDelivery>;
  drivers: DriverRow[];
  lorries: LorryOpt[];
}) {
  const notify = useNotify();
  const [warehouse, setWarehouse] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, Partial<Crew>>>({});
  const [applying, setApplying] = useState<string | null>(null);
  const [saved, setSaved] = useState<string[]>([]);
  const [unsaved, setUnsaved] = useState<RunMissingStops[]>([]);

  const day = useMemo(() => dayPlanRows(orders, date), [orders, date]);
  const depot = day.warehouses.find((w) => w.id === warehouse) ?? day.warehouses.at(0) ?? null;
  const past = date < todayIso();
  const toPlan = depot?.docNos.filter((d) => !saved.includes(d)) ?? [];
  const plan = useDayPlan(date, depot?.id ?? null, loaded && !past ? toPlan : [], applying !== null);
  const { data: helpers = [] } = useHelpers();
  const leave = useDriverLeave();
  const locks = useDayLocks({ from: date, to: date });
  const locked = (locks.data ?? []).some((l) => l.warehouseId === null || depot?.ids.includes(l.warehouseId));

  const warehouseOptions = day.warehouses.map((w) => ({ value: w.id, label: `${w.label} (${w.docNos.length})` }));
  const pickWarehouse = (id: string) => { setPicked({}); setWarehouse(id); };

  const crewOf = (t: AssignedTrip): Crew => ({ lorryId: t.lorryId, driverId: t.driverId, helperId: t.helperId, ...picked[t.key] });

  const blockedBy = (t: AssignedTrip): string | null => {
    const docs = t.stops.map((s) => s.ref).filter((ref) => day.noDeliveryOrder.has(ref));
    return docs.length === 0 ? null
      : `This run can be applied once these have a delivery order: ${docs.join(', ')}. To leave one out, change its Delivery Date.`;
  };

  const save = async (key: string, run: Omit<RunMissingStops, 'tripId'>, startTripId: string | null) => {
    setApplying(key);
    let tripId = startTripId;
    const failed: Array<{ stop: RunStop; why: string }> = [];
    for (const stop of run.stops) {
      try {
        const res = await sched.mutateAsync({ ...stop.vars, ...(tripId ? { tripId } : { newRun: true }) });
        if (res.tripWiring?.failed) failed.push({ stop, why: res.tripWiring.reason });
        else tripId = res.trip?.id ?? tripId;
      } catch (e) {
        failed.push({ stop, why: e instanceof Error ? e.message : 'not saved' });
      }
    }
    const left = failed.map((f) => f.stop);
    const savedRefs = run.stops.filter((s) => !left.includes(s)).map((s) => s.ref);
    setUnsaved((prev) => [
      ...prev.map((u) => ({ ...u, stops: u.stops.filter((s) => !savedRefs.includes(s.ref) && !run.stops.includes(s)) })).filter((u) => u.stops.length > 0),
      ...(tripId && left.length > 0 ? [{ ...run, stops: left, tripId }] : []),
    ]);
    setSaved((prev) => [...prev, ...savedRefs]);
    setPicked(({ [key]: _applied, ...rest }) => rest);
    setApplying(null);
    void notify({
      title: failed.length > 0 ? 'Some stops were not saved' : 'Run saved',
      body: [
        `${run.stops.length - failed.length} of ${run.stops.length} stops put on ${run.plate} for ${fmtDate(run.date)}. No customer message was sent.`,
        ...failed.map((f) => `${f.stop.ref}: ${f.why}`),
      ].join(' '),
      tone: failed.length > 0 ? 'error' : 'info',
    });
  };

  const apply = (t: AssignedTrip) => {
    const crew = crewOf(t);
    const routed = t.sequence?.sequence ?? [];
    const unrouted = t.stops.filter((s) => !routed.some((r) => r.ref === s.ref))
      .map((s, i) => ({ ref: s.ref, order: routed.length + i + 1, etaOffsetS: undefined, legDistanceM: undefined, legDurationS: undefined }));
    const stops = [...routed, ...unrouted].flatMap((s) => day.rows
      .filter((o) => o.so_doc_no === s.ref && depot?.ids.includes(o.warehouse_id ?? ''))
      .map((row): RunStop => ({
        ref: s.ref,
        vars: {
          ...soRowTarget(row), tripDate: date, lorryId: crew.lorryId,
          driverId: crew.driverId ?? undefined, helper1Id: crew.helperId ?? undefined,
          stopNo: s.order, etaOffsetS: s.etaOffsetS, legDistanceM: s.legDistanceM, legDurationS: s.legDurationS,
        },
      })));
    void save(t.key, { date, plate: lorries.find((l) => l.id === crew.lorryId)?.plate ?? t.plate, stops }, null);
  };

  const override = (t: AssignedTrip, patch: Partial<Crew>) => setPicked((p) => ({
    ...p,
    [t.key]: patch.lorryId === undefined ? { ...p[t.key], ...patch }
      : patch.lorryId === t.lorryId ? {}
      : { lorryId: patch.lorryId, driverId: null, helperId: null },
  }));

  const r = plan.data;
  return createPortal(
    <Modal title="Next-day plan" ariaLabel="Next-day plan" onClose={onClose}>
      <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'center' }}>
        <DateField value={date} onChange={(iso) => { if (iso) { setPicked({}); onDate(iso); } }} aria-label="Plan date" />
        {depot && day.warehouses.length > 1 && (day.warehouses.length > 4
          ? <SearchableSelect ariaLabel="Warehouse" value={depot.id} onChange={pickWarehouse} options={warehouseOptions} />
          : <Segmented label="Warehouse" value={depot.id} onChange={pickWarehouse} options={warehouseOptions} />)}
        <span style={muted}>
          {day.warehouses.reduce((n, w) => n + w.docNos.length, 0)} to plan, {day.onLorry} already on a lorry. Nothing is saved until you apply a run.
        </span>
      </div>
      {locked && <div role="note" style={muted}>This day is locked in Delivery Date. You can still put its orders on a lorry.</div>}
      {unsaved.map((u) => (
        <div key={u.tripId} role="alert" style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'center' }}>
          <span>Not saved on {u.plate} for {fmtDate(u.date)}: {u.stops.map((s) => s.ref).join(', ')}.</span>
          <Button variant="secondary" disabled={applying !== null} onClick={() => void save(u.tripId, u, u.tripId)}>
            {applying === u.tripId ? 'Saving...' : 'Try these again'}
          </Button>
        </div>
      ))}
      {past ? <p>This date has passed. Pick today or a later day.</p>
        : failed && !loaded ? <p role="alert">Some orders could not be loaded, so no plan was made. Close this and refresh the board.</p>
        : !loaded ? <p role="status">Loading the orders...</p>
        : toPlan.length === 0 ? <p>No order dated {fmtDate(date)} is waiting for a lorry.</p>
        : plan.isError ? (
          <LoadFailed text={`The plan could not be made: ${plan.error.message}`} onRetry={() => void plan.refetch()} />
        ) : !r ? <p role="status">Working out the lorries...</p>
        : (
          <>
            {r.trips.length === 0 && <p>No run could be made for these orders. The reasons are below.</p>}
            {r.trips.map((t) => (
              <section key={t.key} aria-label={`Run for ${t.plate}`} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                <AssignTripCard trip={t} eff={crewOf(t)} lorries={lorries.filter((l) => l.id === t.lorryId || !r.excludedLorries.some((x) => x.id === l.id))} drivers={drivers} helpers={helpers} leaveRows={leave.data}
                  onOverride={(patch) => override(t, patch)}
                  onApply={() => apply(t)} applying={applying === null ? null : applying === t.key ? 'this' : 'other'} applyBlocked={blockedBy(t)} />
                <ul style={{ ...muted, margin: 0, paddingLeft: 18, listStyle: 'disc' }}>
                  {runReasons(t, crewOf(t).lorryId).map((line) => <li key={line}>{line}</li>)}
                </ul>
              </section>
            ))}
            {r.overflow.map((o) => <Left key={o.key} title={`Left over: ${o.reason}`} docs={o.orders} />)}
            {[...new Set(r.unassigned.map((u) => u.reason))].map((reason) => (
              <Left key={reason} title={`Not planned: ${reason}`} docs={r.unassigned.filter((u) => u.reason === reason).flatMap((u) => u.orders)} />
            ))}
            <Left title="Lorries not used" docs={r.excludedLorries.map((l) => `${l.plate} (${l.status})`)} />
          </>
        )}
      {loaded && !past && <Left title="No warehouse on the order" docs={day.noWarehouse} />}
    </Modal>,
    document.body,
  );
}
