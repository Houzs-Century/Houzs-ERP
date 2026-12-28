import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { fmtDate } from '@2990s/shared';
import { Modal } from '../../vendor/scm/components/Modal';
import { DateField } from '../../vendor/scm/components/DateField';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { useHelpers } from '../../vendor/scm/lib/helpers-queries';
import type { DriverRow } from '../../vendor/scm/lib/drivers-queries';
import { useDayLocks, useDayPlan, useDriverLeave, type AssignedTrip } from '../../vendor/scm/lib/delivery-zones-queries';
import type { PlanningOrder, useScheduleDelivery } from '../../vendor/scm/lib/delivery-planning-queries';
import { dayPlanRows, runReasons } from '../../vendor/scm/lib/next-day-plan';
import { soRowTarget } from '../../../../shared/src/lib/fleet-day/row-target';
import { todayIso } from '../../lib/tableHighlight';
import { AssignTripCard, type LorryOpt } from './delivery-propose-ui';
import { Segmented } from './reports/reportParts';

type Crew = { lorryId: string | null; driverId: string | null; helperId: string | null };

const muted = { color: 'var(--fg-muted)', fontSize: 'var(--fs-13)' } as const;

const Left = ({ title, docs }: { title: string; docs: readonly string[] }) => (docs.length === 0 ? null : (
  <div style={{ fontSize: 'var(--fs-13)' }}>
    <strong>{title} ({docs.length})</strong>
    <div style={{ ...muted, overflowWrap: 'anywhere' }}>{docs.join(', ')}</div>
  </div>
));

/** Suggested lorry, crew and stop order for the sales orders dated for one day. Nothing is saved until a run
 *  is applied; applying goes through the same schedule save as the board. */
export function NextDayPlan({ date, onDate, onClose, orders, loaded, sched, drivers, lorries }: {
  date: string;
  onDate: (date: string) => void;
  onClose: () => void;
  orders: readonly PlanningOrder[];
  loaded: boolean;
  sched: ReturnType<typeof useScheduleDelivery>;
  drivers: DriverRow[];
  lorries: LorryOpt[];
}) {
  const notify = useNotify();
  const [warehouse, setWarehouse] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, Partial<Crew>>>({});
  const [applying, setApplying] = useState<string | null>(null);

  const day = useMemo(() => dayPlanRows(orders, date), [orders, date]);
  const depot = day.warehouses.find((w) => w.id === warehouse) ?? day.warehouses.at(0) ?? null;
  const past = date < todayIso();
  const plan = useDayPlan(date, depot?.id ?? null, loaded && !past ? depot?.docNos ?? [] : [], applying !== null);
  const { data: helpers = [] } = useHelpers();
  const leave = useDriverLeave();
  const locks = useDayLocks({ from: date, to: date });
  const locked = (locks.data ?? []).some((l) => l.warehouseId === null || depot?.ids.includes(l.warehouseId));

  const crewOf = (t: AssignedTrip): Crew => ({ lorryId: t.lorryId, driverId: t.driverId, helperId: t.helperId, ...picked[t.key] });

  const blockedBy = (t: AssignedTrip): string | null => {
    const docs = t.stops.map((s) => s.ref).filter((ref) => day.noDeliveryOrder.has(ref));
    return docs.length === 0 ? null
      : `This run can be applied once these have a delivery order: ${docs.join(', ')}. To leave one out, change its Delivery Date.`;
  };

  const apply = async (t: AssignedTrip) => {
    const crew = crewOf(t);
    setApplying(t.key);
    const failed: string[] = [];
    let saved = 0;
    const routed = t.sequence?.sequence ?? [];
    const unrouted = t.stops.filter((s) => !routed.some((r) => r.ref === s.ref))
      .map((s, i) => ({ ref: s.ref, order: routed.length + i + 1, etaOffsetS: undefined, legDistanceM: undefined, legDurationS: undefined }));
    const stops = [...routed, ...unrouted];
    for (const s of stops) {
      for (const row of day.rows.filter((o) => o.so_doc_no === s.ref && depot?.ids.includes(o.warehouse_id ?? ''))) {
        try {
          const res = await sched.mutateAsync({
            ...soRowTarget(row), tripDate: date, lorryId: crew.lorryId,
            driverId: crew.driverId ?? undefined, helper1Id: crew.helperId ?? undefined,
            stopNo: s.order, etaOffsetS: s.etaOffsetS, legDistanceM: s.legDistanceM, legDurationS: s.legDurationS,
          });
          if (res.tripWiring?.failed) failed.push(`${s.ref}: ${res.tripWiring.reason}`);
          else saved += 1;
        } catch (e) {
          failed.push(`${s.ref}: ${e instanceof Error ? e.message : 'not saved'}`);
        }
      }
    }
    setPicked({});
    setApplying(null);
    void notify({
      title: failed.length > 0 ? 'Some stops were not saved' : 'Run saved',
      body: `${saved} of ${saved + failed.length} stops put on ${lorries.find((l) => l.id === crew.lorryId)?.plate ?? t.plate} for ${fmtDate(date)}. No customer message was sent.${failed.length > 0 ? ` ${failed.join(' ')}` : ''}`,
      tone: failed.length > 0 ? 'error' : 'info',
    });
  };

  const r = plan.data;
  return createPortal(
    <Modal title="Next-day plan" ariaLabel="Next-day plan" onClose={onClose}>
      <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'center' }}>
        <DateField value={date} onChange={(iso) => { if (iso) { setPicked({}); onDate(iso); } }} aria-label="Plan date" />
        {day.warehouses.length > 1 && depot && (
          <Segmented label="Warehouse" value={depot.id} onChange={(id) => { setPicked({}); setWarehouse(id); }}
            options={day.warehouses.map((w) => ({ value: w.id, label: `${w.label} (${w.docNos.length})` }))} />
        )}
        <span style={muted}>
          {day.warehouses.reduce((n, w) => n + w.docNos.length, 0)} to plan, {day.onLorry} already on a lorry. Nothing is saved until you apply a run.
        </span>
      </div>
      {locked && <div role="note" style={muted}>This day is locked in Delivery Date. You can still put its orders on a lorry.</div>}
      {past ? <p>This date has passed. Pick today or a later day.</p>
        : !loaded ? <p role="status">Loading the orders...</p>
        : !depot ? <p>No order dated {fmtDate(date)} is waiting for a lorry.</p>
        : plan.isError ? (
          <p role="alert">The plan could not be made: {plan.error.message}{' '}
            <button type="button" onClick={() => void plan.refetch()} style={{ textDecoration: 'underline' }}>Try again</button>
          </p>
        ) : !r ? <p role="status">Working out the lorries...</p>
        : (
          <>
            {r.trips.length === 0 && <p>No own lorry is free for these orders.</p>}
            {r.trips.map((t) => (
              <section key={t.key} aria-label={`Run for ${t.plate}`} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                <AssignTripCard trip={t} eff={crewOf(t)} lorries={lorries} drivers={drivers} helpers={helpers} leaveRows={leave.data}
                  onOverride={(patch) => setPicked((p) => ({ ...p, [t.key]: { ...p[t.key], ...patch } }))}
                  onApply={() => void apply(t)} applyBusy={applying !== null} applyBlocked={blockedBy(t)} />
                <ul style={{ ...muted, margin: 0, paddingLeft: 18, listStyle: 'disc' }}>
                  {runReasons(t).map((line) => <li key={line}>{line}</li>)}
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
