/* ----------------------------------------------------------------------------
   PackingListsSection — the PACKING LISTS surface, under Last Mile Delivery.

   The owner put it here on purpose (2026-08-25): 「packing list 不是跟着 delivery
   order 走的，应该挂在 transportation 的 last-mile delivery 模块下。因为我们还有我
   们的 delivery 那一边，可能掺杂了不一样公司的一些 DO」— a run can legitimately
   carry both companies' delivery orders, so the list belongs to the RUN, not to
   any one document.

   ONE ROW PER TRIP for the chosen day, because that is what a packing list is:
   one lorry, one day. Three lorries out today = three rows.

   Extracted as its own component rather than written into FleetDay.tsx so that
   page keeps its size; FleetDay mounts it and owns the date + depot, which are
   already its URL state.

   THE CHIP MAY REFUSE TO ANSWER. `rollupDeliveryStatus` returns null when there
   is no readable delivery order on the run, and this renders a dash for that
   rather than a confident "Delivered 0/0" — the company predicate matching
   nothing and a run with nothing on it are the same shape from here.
   ---------------------------------------------------------------------------- */

import { useState } from 'react';
import { Printer, QrCode, PackageCheck } from 'lucide-react';
import { Button } from '../../../components/Button';
import { Badge } from '../../../components/Badge';
import { DataTable, type Column } from '../../../components/DataTable';
import { usePackingLists, usePackingRegions, usePackingScanStatus, type PackingListRow } from '../lib/packing-list-queries';
import { rollupDeliveryStatus, rollupLabel, fmtM3, type PackingView } from '../lib/packing-list-model';
import { usePackingPrint } from './usePackingPrint';
import { DateField } from './DateField';
import { DoPackingRegionsTable } from './DoPackingRegionsTable';
import { fmtDate } from '../../../../../shared/src/vendor/shared/format';

const TONE_FOR: Record<string, 'neutral' | 'warning' | 'success'> = {
  Draft: 'neutral',
  Confirmed: 'warning',
  Loaded: 'warning',
  'In Transit': 'warning',
  Delivered: 'success',
};

/* Owner 2026-12-03: print here By lorry OR By region like the Delivery Orders tab, and
   reach DOs that have no lorry yet: By region lists every DO of the day, lorry or not,
   exactly like the Delivery Orders tab. The date and the switch are the page's URL
   state, owned by FleetDay and passed in. */
export function PackingListsSection(props: {
  date: string;
  warehouseId: string | null;
  onDateChange: (iso: string | null) => void;
  view: PackingView;
  onViewChange: (view: PackingView) => void;
}) {
  const { date, warehouseId, view } = props;
  const byRegion = view !== 'lorry';
  const query = usePackingLists({ date, warehouseId, scope: 'tms' });
  const regionQuery = usePackingRegions({ date, unassignedOnly: false, enabled: byRegion, scope: 'tms' });
  const regions = regionQuery.data?.regions ?? [];
  const regionDos = regions.reduce((n, r) => n + r.do_count, 0);
  const scanSheets = usePackingScanStatus(date).data?.sheets;
  const [qrOpen, setQrOpen] = useState<Set<string>>(new Set());
  const lists = query.data?.lists ?? [];
  const print = usePackingPrint(date, 'tms');
  const printRegions = view === 'customer' ? print.customers : print.regions;
  const nr = regions.length;
  const kinds: Array<{ view: PackingView; label: string; badge: string | null }> = [
    { view: 'lorry', label: 'By lorry', badge: query.data ? String(lists.length) : null },
    { view: 'region', label: 'By region', badge: regionQuery.data ? `${regionDos} DO` : null },
    { view: 'customer', label: 'By customer', badge: regionQuery.data ? `${regionDos} DO` : null },
  ];

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const toggleQr = (tripId: string) =>
    setQrOpen((prev) => (prev.has(tripId) ? new Set() : new Set([tripId])));
  const columns: Column<PackingListRow>[] = [
    { key: 'trip', label: 'Packing / Trip no', render: (l) => <span className="font-mono text-ink">{l.trip_no ?? '—'}</span>, getValue: (l) => l.trip_no ?? '' },
    { key: 'date', label: 'Date', render: (l) => fmtDate(l.trip_date ?? date), getValue: (l) => l.trip_date ?? date, exportFormat: 'date' },
    { key: 'lorry', label: 'Lorry', render: (l) => <span className="font-mono font-semibold text-ink">{l.lorry_plate ?? '—'}</span>, getValue: (l) => l.lorry_plate ?? '' },
    { key: 'driver', label: 'Driver', render: (l) => l.driver_name ?? '—', getValue: (l) => l.driver_name ?? '' },
    { key: 'dos', label: 'DOs', align: 'right', render: (l) => l.do_count, getValue: (l) => l.do_count, exportFormat: 'number' },
    { key: 'stops', label: 'Stops', align: 'right', render: (l) => l.stop_count, getValue: (l) => l.stop_count, exportFormat: 'number' },
    { key: 'units', label: 'Units', align: 'right', render: (l) => l.units, getValue: (l) => l.units, exportFormat: 'number' },
    {
      key: 'volume', label: 'Volume', align: 'right',
      render: (l) => {
        const volume = fmtM3(l.m3_milli);
        return <span title={volume ? undefined : 'No delivery order on this run carries a volume figure'}>{volume ?? '—'}</span>;
      },
      getValue: (l) => fmtM3(l.m3_milli) ?? '',
    },
    {
      key: 'status', label: 'Delivery status',
      render: (l) => {
        const rollup = rollupDeliveryStatus(l.stops);
        const label = rollupLabel(rollup);
        return (
          <>
            {label
              ? <Badge tone={TONE_FOR[rollup?.label ?? ''] ?? 'neutral'} caseless>{label}</Badge>
              : <span className="text-ink-muted" title="No delivery order on this run could be read">—</span>}
            {rollup && rollup.cancelled > 0 && <span className="ml-1.5 text-[11px] text-ink-muted">{rollup.cancelled} cancelled</span>}
          </>
        );
      },
      getValue: (l) => rollupLabel(rollupDeliveryStatus(l.stops)) ?? '',
    },
    {
      key: 'actions', label: 'Actions', align: 'right',
      render: (l) => (
        <>
          <Button variant="ghost" icon={<Printer size={13} />} disabled={print.busy} onClick={() => print.one(l, 'print')}>
            Print
          </Button>
          {l.source === 'trip' && (
            <Button variant="ghost" icon={<QrCode size={13} />} onClick={() => toggleQr(l.trip_id)}>
              QR
            </Button>
          )}
        </>
      ),
    },
  ];

  return (
    <div className="mt-4 space-y-3 rounded-md border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <PackageCheck size={14} strokeWidth={1.75} />
        <span className="text-[13px] font-semibold text-ink">Packing lists</span>
        <span className="text-[11.5px] text-ink-muted">
          {view === 'customer'
            ? 'One per region per day with every customer, no lorry and no stop sequence. Part A picks by category; Part B lists each customer.'
            : view === 'region'
            ? 'One per region per day, every delivery order whether or not it has a lorry. Picks by category.'
            : 'One per lorry per day. Part A picks by category; Part B loads the last customer first.'}
        </span>
        <span className="flex-1" />
        {byRegion ? (
          <Button
            variant="primary"
            icon={<Printer size={13} />}
            disabled={print.busy || nr === 0}
            onClick={() => printRegions(regions, 'print')}
          >
            {print.busy ? 'Preparing…' : `Print all ${nr} ${nr === 1 ? 'region' : 'regions'} for ${fmtDate(date)}`}
          </Button>
        ) : (
          <Button
            variant="primary"
            icon={<Printer size={13} />}
            disabled={print.busy || lists.length === 0}
            onClick={() => print.all(lists, 'print')}
          >
            {print.busy ? 'Preparing…' : `Print all for ${fmtDate(date)}`}
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="rounded-md border border-border bg-surface">
          <DateField
            value={date}
            onChange={(iso) => props.onDateChange(iso || null)}
            aria-label="Packing list date"
            className="border-0 bg-transparent px-2 py-1.5 text-[13px] font-semibold text-ink"
          />
        </div>
        <div role="group" aria-label="Kind of packing list" className="inline-flex rounded-md border border-border bg-surface p-0.5">
          {kinds.map((k) => (
            <button
              key={k.label}
              type="button"
              aria-pressed={view === k.view}
              onClick={() => props.onViewChange(k.view)}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1 text-[12px] font-semibold ${view === k.view ? 'bg-primary text-white' : 'text-ink-muted hover:text-ink'}`}
            >
              {k.label}
              {k.badge && <span className={`rounded-full px-1.5 text-[11px] tabular-nums ${view === k.view ? 'bg-white/20' : 'bg-surface-2'}`}>{k.badge}</span>}
            </button>
          ))}
        </div>
      </div>
      {print.error && <p role="alert" className="text-[12px] text-err">{print.error}</p>}

      {view !== 'lorry' ? (
        <DoPackingRegionsTable
          date={date}
          kind={view}
          regions={regionQuery.data ? regions : null}
          loading={regionQuery.isLoading}
          error={regionQuery.error ? `Could not load the delivery orders by region for this day. ${regionQuery.error instanceof Error ? regionQuery.error.message : ''}` : null}
          scanSheets={scanSheets}
          busy={print.busy}
          onPrint={printRegions}
        />
      ) : (
      <DataTable<PackingListRow>
        tableId="packing-lists"
        exportName={`packing-lists-${date}`}
        exportXlsx
        columns={columns}
        rows={query.error ? null : query.data ? lists : null}
        loading={query.isLoading}
        error={query.error ? `Could not load the packing lists for this day. ${query.error instanceof Error ? query.error.message : ''}` : null}
        emptyLabel="No lorry has delivery orders on this day yet. A packing list appears for every lorry once Delivery Planning puts a lorry on its delivery orders."
        getRowKey={(list) => list.trip_id}
        expandable={{
          render: () => <QrNote origin={origin} />,
          rowKey: (list) => list.trip_id,
          expandedIds: qrOpen,
          onExpandedChange: setQrOpen,
        }}
      />
      )}
    </div>
  );
}

function QrNote({ origin }: { origin: string }) {
  const runOrigin = origin ? `${origin.replace(/\/+$/, '')}/d/…` : '';
  return (
    <p className="py-1 text-[11.5px] text-ink-secondary">
      The printed sheet carries a scannable code for this run. It opens{' '}
      <span className="break-all font-mono">{runOrigin}</span> — a PUBLIC page: anyone holding the
      printed sheet can open it without signing in, and scanning it records the next step for every drop on
      this run. Treat the sheet like the goods. If one goes astray, ask the office to revoke its code.
    </p>
  );
}
