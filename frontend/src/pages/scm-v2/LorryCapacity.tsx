
import { dailyTotalsByLorry, diffPct, fmtDrive, fmtKm, roadTotalsByLorry, useRoadDaily, useRoadFigures } from '../../vendor/scm/lib/lorry-routes-queries';
import { LorryRoadDaily } from './LorryRoadDaily';
import { ratePctText, useOnTime } from '../../vendor/scm/lib/on-time-queries';
import { useMemo, useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { OWN_MONEY_NOTE } from './logisticMoney';
import { fmtSen, fmtDate } from '@2990s/shared';
import { DataTable, type Column } from '../../components/DataTable';
import { Panel, Toggle } from '../../components/scm-v2/OverviewKit';
import { Tile } from '../../components/scm-v2/Charts';
import {
  useLorryCapacity,
  useToggleLorryInHouse,
  useSetRepairDays,
  type FleetFilter,
  type LorryCapacityRow,
} from '../../vendor/scm/lib/lorry-capacity-queries';
import { capacityFromOverview, capacityTotals, tripsText } from './logisticCapacity';
import type { LorryRow } from './LogisticDailySection';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import styles from './LorryCapacity.module.css';

const FLEET_TABS: Array<[FleetFilter, string]> = [
  ['internal', 'In-house'],
  ['outsourced', 'Outsourced'],
  ['all', 'All'],
];

const dash = '—';
function numOrDash(n: number | null | undefined, dp = 0): string {
  if (n == null || !Number.isFinite(n)) return dash;
  return n.toLocaleString('en-MY', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
function pctOrDash(frac: number | null | undefined): string {
  if (frac == null || !Number.isFinite(frac)) return dash;
  return `${Math.round(frac * 100)}%`;
}
function centiOrDash(centi: number | null | undefined): string {
  if (centi == null) return dash;
  return fmtSen(centi);
}

const MONEY_COLUMNS = new Set(['delivery_revenue', 'revenue_per_order', 'revenue_per_trip', 'running_cost']);

function utilClass(frac: number | null): string {
  if (frac == null) return styles.utilMid!;
  if (frac < 0.6) return styles.utilLow!;
  if (frac < 0.9) return styles.utilMid!;
  return styles.utilHigh!;
}

/** Lorry Capacity as the Logistic Overview's second view (owner 2026-11-07): the period
 *  is the overview's, and the figures come from the overview's lorry rows so the two
 *  pages agree; this read adds the lorry list, in-house flag and running cost; Google km / GPS km /
 *  Google time / Drive time come from the lorry-day figures (lorry-routes). */
export const LorryCapacity = ({ period, overviewLorries }: { period: { from: string; to: string }; overviewLorries: LorryRow[] }) => {
  const [params, setParams] = useSearchParams();
  const notify = useNotify();
  /* Own lorries by default (owner 2026-11-08); All and Outsourced stay one click away. */
  const fleetParam = (params.get('fleet') as FleetFilter) ?? 'internal';
  const fleet: FleetFilter = FLEET_TABS.some(([key]) => key === fleetParam) ? fleetParam : 'internal';
  const { from, to } = period;
  const setFleet = (f: FleetFilter) => {
    const next = new URLSearchParams(params);
    if (f === 'internal') next.delete('fleet'); else next.set('fleet', f);
    setParams(next, { replace: true });
  };

  const { data, isLoading, error } = useLorryCapacity({ from, to, fleet });
  const toggleInHouse = useToggleLorryInHouse();
  const setRepair = useSetRepairDays();

  const rows = useMemo<LorryCapacityRow[]>(() => capacityFromOverview(data?.lorries ?? [], overviewLorries), [data, overviewLorries]);
  /* Road distance and driving time, home and back, from the Last Mile runs (owner 2026-11-08). */
  const road = useRoadFigures(from, to, null);
  const roadBy = useMemo(() => roadTotalsByLorry(road.data ?? []), [road.data]);
  const daily = useRoadDaily(from, to);
  const dailyBy = useMemo(() => dailyTotalsByLorry(daily.data?.days ?? []), [daily.data]);
  const onTime = useOnTime(from, to, null);
  const onTimeBy = useMemo(() => new Map((onTime.data?.byLorry ?? []).filter((g) => g.lorryId).map((g) => [g.lorryId as string, g])), [onTime.data]);
  const plateById = useMemo(() => new Map((data?.lorries ?? []).map((l) => [l.lorry_id, l.plate])), [data]);
  const totals = useMemo(() => capacityTotals(rows), [rows]);
  const showMoney = !!data && data.moneyScope !== 'own';

  /* Sample-parity search (owner 2026-07-25: every table = the SO table):
     client-side over the loaded fleet — plate or type. */
  const [search, setSearch] = useState('');
  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (l) => l.plate.toLowerCase().includes(q) || (l.type ?? '').toLowerCase().includes(q),
    );
  }, [rows, search]);

  /* The 16 metric columns, DataTable-shaped: getValue powers sort / funnel
     filter / CSV export on every column (#1200 contract); the two INTERACTIVE
     cells (In-house toggle, Repair Days editor) keep their exact mutation
     semantics inside render. The old hand-rolled <tfoot> "Fleet total" row is
     gone on purpose — every one of its values already sits in the StatCard
     strip above, and DataTable has no footer concept. */
  const columns = useMemo<Column<LorryCapacityRow>[]>(() => [
    {
      key: 'plate', label: 'Lorry', width: '140px',
      getValue: (l) => l.plate,
      render: (l) => (
        <span className="inline-flex items-center gap-1.5">
          <span className={styles.plate}>{l.plate}</span>
          {l.type && l.type !== 'OTHER' && (
            <span className={styles.lorryType}>
              {l.type.replace(/^LORRY_/, '').replace(/FT$/, 'ft')}
            </span>
          )}
        </span>
      ),
    },
    {
      key: 'is_internal', label: 'In-house', width: '90px', align: 'center',
      getValue: (l) => l.is_internal,
      render: (l) => (
        <label className={styles.checkCell} onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            checked={l.is_internal}
            onChange={(e) => toggleInHouse.mutate({ id: l.lorry_id, isInternal: e.target.checked })}
          />
        </label>
      ),
    },
    { key: 'work_days', label: 'Work Days', align: 'right', getValue: (l) => l.work_days, render: (l) => numOrDash(l.work_days) },
    {
      key: 'repair_days', label: 'Repair Days', width: '104px', align: 'right',
      getValue: (l) => l.repair_days,
      render: (l) => (
        <RepairDaysCell
          lorry={l}
          onSetRepair={(days) =>
            setRepair.mutate(
              { id: l.lorry_id, from, to, days },
              { onError: (e) => notify({ title: "Couldn't save repair days.", body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' }) },
            )}
        />
      ),
    },
    { key: 'available_days', label: 'Available Days', align: 'right', getValue: (l) => l.available_days, render: (l) => numOrDash(l.available_days) },
    {
      key: 'utilisation', label: 'Utilisation', align: 'right',
      getValue: (l) => l.utilisation ?? null,
      render: (l) => (
        <span className={`${styles.utilPill} ${utilClass(l.utilisation)}`}>
          {pctOrDash(l.utilisation)}
        </span>
      ),
    },
    { key: 'total_trips', label: 'Total Trips', align: 'right', getValue: (l) => l.total_trips, render: (l) => tripsText(l.total_trips) },
    { key: 'delivery_days', label: 'Delivery Trips', align: 'right', getValue: (l) => l.delivery_days, render: (l) => tripsText(l.delivery_days) },
    { key: 'deliveries', label: 'Deliveries', align: 'right', getValue: (l) => l.deliveries, render: (l) => numOrDash(l.deliveries) },
    { key: 'orders_per_trip', label: 'Orders/Trip', align: 'right', getValue: (l) => l.orders_per_trip ?? null, render: (l) => numOrDash(l.orders_per_trip, 2) },
    { key: 'setup_dismantle', label: 'Setup/Dismantle', align: 'right', getValue: (l) => l.setup_dismantle, render: (l) => numOrDash(l.setup_dismantle) },
    { key: 'pickups', label: 'Pickups & Transfers', align: 'right', getValue: (l) => l.pickups, render: (l) => numOrDash(l.pickups) },
    { key: 'services', label: 'Services', align: 'right', getValue: (l) => l.services, render: (l) => numOrDash(l.services) },
    { key: 'delivery_revenue', label: 'Delivery Revenue', align: 'right', getValue: (l) => l.delivery_revenue_sen ?? null, render: (l) => <span className={styles.money}>{centiOrDash(l.delivery_revenue_sen)}</span> },
    { key: 'revenue_per_order', label: 'Revenue/Order', align: 'right', getValue: (l) => l.revenue_per_order_sen ?? null, render: (l) => <span className={styles.money}>{centiOrDash(l.revenue_per_order_sen)}</span> },
    { key: 'revenue_per_trip', label: 'Revenue/Trip', align: 'right', getValue: (l) => l.revenue_per_trip_sen ?? null, render: (l) => <span className={styles.money}>{centiOrDash(l.revenue_per_trip_sen)}</span> },
    { key: 'road_km', label: 'Google km', align: 'right', getValue: (l) => (roadBy.get(l.lorry_id)?.distanceM ?? 0) / 1000, render: (l) => { const r = roadBy.get(l.lorry_id); return r ? fmtKm(r.distanceM) : dash; } },
    { key: 'km', label: 'GPS km', align: 'right', getValue: (l) => dailyBy.get(l.lorry_id)?.gpsKm ?? null, render: (l) => { const g = dailyBy.get(l.lorry_id)?.gpsKm; return g == null ? dash : fmtKm(g * 1000); } },
    { key: 'road_time', label: 'Google time', align: 'right', getValue: (l) => roadBy.get(l.lorry_id)?.durationS ?? 0, render: (l) => { const r = roadBy.get(l.lorry_id); return r ? fmtDrive(r.durationS) : dash; } },
    {
      key: 'drive_time', label: 'Drive time', align: 'right', getValue: (l) => dailyBy.get(l.lorry_id)?.driveS ?? null,
      render: (l) => { const t = dailyBy.get(l.lorry_id); return t?.timedStops ? fmtDrive(t.driveS) : dash; },
    },
    {
      key: 'time_diff', label: 'Time diff', align: 'right', getValue: (l) => dailyBy.get(l.lorry_id)?.driveS ?? null,
      render: (l) => { const t = dailyBy.get(l.lorry_id); return (t?.timedStops ? diffPct(t.driveS, t.googleTimedS) : null) ?? dash; },
    },
    {
      key: 'on_time_rate', label: 'On-time rate', align: 'right', getValue: (l) => onTimeBy.get(l.lorry_id)?.ratePct ?? null,
      render: (l) => { const g = onTimeBy.get(l.lorry_id); return g?.delivered ? <span title={`${g.onTime + g.early} of ${g.delivered} delivered on or before the promised date`}>{ratePctText(g.ratePct)}</span> : dash; },
    },
    { key: 'running_cost', label: 'Running Cost', align: 'right', getValue: (l) => l.running_cost_sen ?? null, render: (l) => <span className={styles.money}>{centiOrDash(l.running_cost_sen)}</span> },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [toggleInHouse, setRepair, from, to, notify, roadBy, dailyBy, onTimeBy]);

  const shownColumns = showMoney ? columns : columns.filter((col) => !MONEY_COLUMNS.has(col.key));
  const plural = (n: number, one: string, more: string) => `${numOrDash(n)} ${n === 1 ? one : more}`;
  const util = totals.utilisation;

  return (
    <div className="space-y-4">
      <Panel phone="open" title="How full the lorries were" note={`${fmtDate(from)} – ${fmtDate(to)}`} how={[
        'Used: trips divided by the days the lorries could go out.',
        'A run of under 3 orders counts as half a trip, as on Deliveries.',
        'KL, Southern and Northern only.',
      ]}
        right={<Toggle value={fleet} options={FLEET_TABS} onChange={setFleet} />}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
          <Tile label="Used" tone={util == null ? 'muted' : util >= 1 ? 'good' : 'bad'} trend={null} onClick={null}
            value={pctOrDash(util)} note={`${tripsText(totals.total_trips)} trips in ${plural(totals.available_days, 'day', 'days')}`} />
          <Tile label="Lorries" tone="main" trend={null} onClick={null} value={numOrDash(totals.lorries)} note={fleet === 'internal' ? 'our own' : fleet === 'outsourced' ? 'outsourced' : 'own and outsourced'} />
          <Tile label="Orders per delivery trip" tone="main" trend={null} onClick={null} value={numOrDash(totals.orders_per_delivery_trip, 2)} note="more is better" />
          {showMoney && <>
            <Tile label="Delivered" tone="main" trend={null} onClick={null} value={centiOrDash(totals.delivery_revenue_sen)} note={totals.revenue_per_order_sen == null ? 'nothing delivered yet' : `${fmtSen(totals.revenue_per_order_sen)} an order`} />
            <Tile label="Delivered per trip" tone="main" trend={null} onClick={null} value={centiOrDash(totals.revenue_per_trip_sen)} note="delivery trips only" />
          </>}
        </div>
      {data?.moneyScope === 'own' && <p className="mt-3 text-[12.5px] text-ink-secondary">{OWN_MONEY_NOTE}</p>}
      {showMoney && data.km_incomplete && (
        <p role="status" className="mt-3 text-sm text-amber-700 dark:text-amber-300">Running cost not shown: {data.km_incomplete}</p>
      )}

      </Panel>

      {/* Per-lorry metric table — the shared DataTable (owner 2026-07-25:
          every table = the SO sample). Sort / funnel filters / Columns drawer /
          CSV export / frozen header all come from the component. */}
      <Panel phone="open" title="Each lorry" how={null}>
      <DataTable<LorryCapacityRow>
        tableId="lorry-capacity"
        exportName="lorry-capacity"
        columns={shownColumns}
        mobileCard={{ primary: 'plate', cells: ['utilisation', 'total_trips', 'deliveries', 'repair_days'] }}
        rows={filteredRows}
        loading={isLoading}
        error={error instanceof Error ? error.message : error ? String(error) : null}
        emptyLabel="No lorries in this fleet view."
        getRowKey={(l) => l.lorry_id}
        search={{
          value: search,
          onChange: setSearch,
          placeholder: 'Search plate or type…',
          totalRecords: filteredRows.length,
        }}
      />
      </Panel>

      <LorryRoadDaily
        days={daily.data?.days ?? []}
        onSite={daily.data?.onSite ?? []}
        plateOf={(id) => plateById.get(id) ?? null}
        loading={daily.isLoading}
        error={daily.error instanceof Error ? daily.error.message : daily.error ? String(daily.error) : null}
      />
    </div>
  );
};

const RepairDaysCell = ({
  lorry, onSetRepair,
}: {
  lorry: LorryCapacityRow;
  onSetRepair: (days: number) => void;
}) => {
  const [repair, setRepair] = useState(String(lorry.repair_days));
  useEffect(() => { setRepair(String(lorry.repair_days)); }, [lorry.repair_days]);

  const commitRepair = () => {
    const n = Math.max(0, Math.round(Number(repair)) || 0);
    if (n !== lorry.repair_days) onSetRepair(n);
    setRepair(String(n));
  };

  return (
    <input
      className={styles.repairInput}
      type="number" min={0} step={1}
      value={repair}
      onChange={(e) => setRepair(e.target.value)}
      onBlur={commitRepair}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      onClick={(e) => e.stopPropagation()}
    />
  );
};
