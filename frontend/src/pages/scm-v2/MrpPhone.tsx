// MRP on a phone: one card per row of the computer table, the short answer on
// the card and every column and order behind "Show all details". Same rows,
// same picks and same Proceed PO as the computer page.
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { MoreHorizontal, Search, SlidersHorizontal, X } from 'lucide-react';
import type { MrpLine, MrpSku, MrpWarehouse } from '../../vendor/scm/lib/mrp-queries';
import { DsTakeNote } from '../../components/DsTakeNote';
import { DateField } from '../../vendor/scm/components/DateField';
import { fmtDate, fmtDateTime, fmtQty } from '../../../../shared/src/vendor/shared/format';
import { myStateLabel } from '../../vendor/scm/lib/canonical-state';
import { sortByText } from '../../vendor/scm/lib/sort-options';
import { rowKey, type AccessoryBySoDoc, type DateBasis, type ModelGroup } from './mrp-model-pipeline';
import { DATE_BASES, DATE_PRESETS, activePreset, groupWarehouses, presetRange } from './mrp-toolbar-logic';
import { distinctLineValues, shortageLineIdsOf, supplierRollup, type MrpLineControls } from './mrp-tree-rows';
import { mrpCardDates, mrpCardState, linesOfGroup, type MrpCardTone } from './mrp-phone';
import { MrpStockSourceTip } from './MrpStockSourceTip';

const TONE: Record<MrpCardTone, string> = {
  short: 'bg-err-bg text-err', late: 'bg-warning-bg text-warning-text', ok: 'bg-synced-bg text-synced',
  move: 'bg-primary-soft text-primary', wait: 'bg-surface-dim text-ink-muted',
};
const BTN = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md border border-border bg-surface px-3 text-[13px] font-semibold text-ink disabled:opacity-50';
const CHIP = (on: boolean) => `min-h-11 rounded-full border px-4 text-[13px] font-semibold ${on ? 'border-primary bg-primary-soft text-primary' : 'border-border bg-surface text-ink-secondary'}`;
const TICK = 'h-5 w-5 shrink-0 accent-primary';
const poAddress = (poNumber: string) => `/scm/purchase-orders?q=${encodeURIComponent(poNumber)}`;

function SoLink({ docNo }: { docNo: string }) {
  return <Link to={`/scm/sales-orders/${encodeURIComponent(docNo)}`} className="inline-block py-1 font-mono font-semibold text-primary underline">{docNo}</Link>;
}

function SupplierPick({ sku, line, controls }: { sku: MrpSku; line: MrpLine; controls: MrpLineControls }) {
  const fallback = sku.suppliers.find((s) => s.isMain) ?? sku.suppliers.at(0);
  if (!fallback) return <span className="text-[13px] font-semibold text-err">No supplier set up</span>;
  return (
    <select
      aria-label={`Supplier for ${sku.itemCode} on ${line.soDocNo}`}
      className="min-h-11 w-full min-w-0 rounded-md border border-border bg-surface px-2 text-[13px]"
      value={controls.lineSupplier[line.soItemId] ?? line.ruleSupplierId ?? fallback.supplierId}
      onChange={(e) => controls.onLineSupplierChange(line.soItemId, e.target.value)}
    >
      {sortByText(sku.suppliers).map((s) => <option key={s.supplierId} value={s.supplierId}>{s.name}{s.isMain ? ' ★' : ''} · {s.code}</option>)}
    </select>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === '' || children === false) return null;
  return (
    <div className="flex justify-between gap-3 py-1">
      <dt className="shrink-0 text-ink-muted">{label}</dt>
      <dd className="min-w-0 text-right [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function OrderLine({ sku, line, controls }: { sku: MrpSku; line: MrpLine; controls: MrpLineControls }) {
  const short = line.source === 'shortage' && line.shortageQty > 0 && Boolean(line.soItemId);
  const advice = line.soItemId ? controls.lineAdvice(line.soItemId) : null;
  return (
    <div className={`rounded-md border p-2.5 ${short ? 'border-err/40' : 'border-border'}`} data-testid="mrp-phone-line">
      <div className="flex min-h-11 items-center gap-3">
        {short && (
          <label className="flex h-11 w-8 items-center">
            <input type="checkbox" className={TICK} checked={controls.selected.has(line.soItemId)}
              onChange={() => controls.onToggleLine(line.soItemId)}
              aria-label={`Select ${sku.variantLabel ?? sku.itemCode} on ${line.soDocNo} to order`} />
          </label>
        )}
        <SoLink docNo={line.soDocNo} />
        <span className="ml-auto text-right text-[13px] font-semibold">
          {short ? <span className="text-err">Short {line.shortageQty}</span> : line.source === 'po' ? 'On order' : 'In stock'}
        </span>
      </div>
      <dl className="text-[13px]">
        <Fact label="Item">{sku.variantLabel ?? sku.itemCode}</Fact>
        <Fact label="Remark">{line.remark}</Fact>
        <Fact label="Customer">{line.debtorName}</Fact>
        <Fact label="State">{line.customerState ? myStateLabel(line.customerState) : null}</Fact>
        <Fact label="Needs">{fmtQty(line.qty)}</Fact>
        {line.source === 'stock' && (
          <Fact label="From stock">
            <MrpStockSourceTip itemCodes={[sku.itemCode]} warehouseId={null} soDocNos={null} soDocNo={line.soDocNo} label={`Where the stock for ${line.soDocNo} comes from`}>
              <span className="inline-block min-h-11 py-3 font-semibold text-primary underline">Where is it?</span>
            </MrpStockSourceTip>
            {line.stockDsNo ? <> <DsTakeNote batch={line.stockDsNo} /></> : null}
          </Fact>
        )}
        {line.source === 'po' && line.poNumber && (
          <Fact label="On order">
            <Link to={poAddress(line.poNumber)} state={{ fullPage: true }} className="inline-block py-1 font-mono font-semibold text-primary underline">{line.poNumber}</Link>
            {line.poEta ? `, arrives ${fmtDate(line.poEta)}` : ''}
          </Fact>
        )}
        {line.source === 'po' && <Fact label="Supplier">{line.poSupplierName}</Fact>}
        <Fact label="SO date">{line.soDate ? fmtDate(line.soDate) : null}</Fact>
        <Fact label="Processing date">{line.processingDate ? fmtDate(line.processingDate) : null}</Fact>
        <Fact label="Delivery date">{line.deliveryDate ? fmtDate(line.deliveryDate) : 'No delivery date'}</Fact>
        <Fact label="Order by">{short && line.orderByDate ? fmtDate(line.orderByDate) : null}</Fact>
      </dl>
      {short && <div className="mt-1"><SupplierPick sku={sku} line={line} controls={controls} /></div>}
      {advice}
    </div>
  );
}

export type MrpPhoneCardProps = {
  group: ModelGroup;
  isSofa: boolean;
  today: string;
  controls: MrpLineControls;
  open: boolean;
  onToggleOpen: () => void;
  moveFrom: string | null;
  transferCell: ReactNode;
  transferPanels: Array<{ key: string; caption?: ReactNode }>;
  advice: ReactNode;
  riders: NonNullable<ReturnType<AccessoryBySoDoc['get']>>;
};

export function MrpPhoneCard({ group: g, isSofa, today, controls, open, onToggleOpen, moveFrom, transferCell, transferPanels, advice, riders }: MrpPhoneCardProps) {
  const state = mrpCardState(g, moveFrom);
  const dates = mrpCardDates(g, today);
  const lines = linesOfGroup(g);
  const shortIds = g.variants.flatMap(shortageLineIdsOf);
  const picked = shortIds.filter((id) => controls.selected.has(id)).length;
  const customers = distinctLineValues(g, (l) => l.debtorName);
  const labels = [...new Set(g.variants.map((v) => v.variantLabel).filter((v): v is string => Boolean(v)))];
  const onlyShortLine = shortIds.length === 1
    ? g.variants.flatMap((sku) => sku.lines.filter((l) => l.soItemId === shortIds[0]).map((line) => ({ sku, line })))[0]
    : undefined;
  const supplier = supplierRollup(g, controls);
  const warehouse = g.warehouseCode ?? g.warehouseName;
  const stock = fmtQty(g.stock);
  const figures: Array<[string, ReactNode, string]> = [
    ['Need', fmtQty(g.qtyNeeded), ''],
    ['Stock', g.stock > 0 ? (
      <MrpStockSourceTip itemCodes={[...new Set(g.variants.map((v) => v.itemCode))]} warehouseId={g.warehouseId}
        soDocNos={new Set(lines.map((l) => l.soDocNo))} soDocNo={null} label={`Orders the ${g.itemCode} stock goes to`}>
        <span className="underline">{stock}</span>
      </MrpStockSourceTip>
    ) : stock, ''],
    ['On order', fmtQty(g.poOutstanding), ''],
    ['Short', fmtQty(g.shortage), g.shortage > 0 ? 'text-err' : ''],
  ];
  return (
    <li className={`rounded-lg border bg-surface p-3 ${g.shortage > 0 ? 'border-err/40' : 'border-border'}`} data-testid="mrp-phone-card">
      <div className="flex min-h-11 items-center gap-2">
        {shortIds.length > 0 && (
          <label className="flex h-11 w-8 shrink-0 items-center">
            <input type="checkbox" className={TICK} checked={picked === shortIds.length}
              ref={(el) => { if (el) el.indeterminate = picked > 0 && picked < shortIds.length; }}
              onChange={(e) => controls.onSetLinesSelected(shortIds, e.target.checked)}
              aria-label={`Select all shortage lines under ${g.itemCode}`} />
          </label>
        )}
        {isSofa ? <span className="min-w-0 text-[15px]"><SoLink docNo={g.itemCode} /></span>
          : <span className="min-w-0 font-mono text-[15px] font-bold [overflow-wrap:anywhere]">{g.itemCode}</span>}
        <span className={`ml-auto max-w-[55%] shrink-0 rounded-md px-2 py-1 text-right text-[12px] font-bold ${TONE[state.tone]}`}>{state.text}</span>
      </div>
      {g.description && <p className="text-[13px] text-ink">{g.description}</p>}
      {labels.filter((l) => l !== g.itemCode && l !== g.description).map((l) => <p key={l} className="text-[12.5px] text-ink-secondary">{l}</p>)}
      <dl className="my-2 grid grid-cols-4 rounded-md bg-surface-dim py-1.5 text-center">
        {figures.map(([label, value, tone]) => (
          <div key={label}>
            <dd className={`text-[16px] font-bold tabular-nums ${tone}`}>{value}</dd>
            <dt className="text-[11px] text-ink-muted">{label}</dt>
          </div>
        ))}
      </dl>
      <p className="text-[13px]">
        <span className={dates.delivery ? '' : 'text-ink-muted'}>
          {dates.delivery ? `${dates.orders.length > 1 ? `${dates.orders.length} orders, first` : 'Deliver'} ${fmtDate(dates.delivery)}` : 'No delivery date'}
        </span>
        {!isSofa && dates.orders.length === 1 && <> · <SoLink docNo={dates.orders[0]!} /></>}
        {customers.length > 0 && <> · {customers.length === 1 ? customers[0] : `${customers.length} customers`}</>}
      </p>
      {dates.orderBy && (
        <p className={`text-[13px] font-semibold ${dates.orderByPast ? 'text-err' : 'text-ink-secondary'}`}>Order by {fmtDate(dates.orderBy)}</p>
      )}
      <div className="mt-1.5 flex items-center gap-2">
        <div className="min-w-0 flex-1">
          {onlyShortLine ? <SupplierPick sku={onlyShortLine.sku} line={onlyShortLine.line} controls={controls} />
            : <span className="text-[13px] text-ink-secondary">{supplier}</span>}
        </div>
        {warehouse && <span className="shrink-0 text-[12px] font-semibold text-ink-muted">{warehouse}</span>}
      </div>
      {advice}
      <button type="button" className={`${BTN} mt-2 w-full`} aria-expanded={open} onClick={onToggleOpen}>
        {open ? 'Hide details' : 'Show all details'}
      </button>
      {open && (
        <div className="mt-2 flex flex-col gap-2">
          <dl className="text-[13px]">
            <Fact label="Warehouse">{g.warehouseName ?? g.warehouseCode}</Fact>
            <Fact label={isSofa ? 'Sales order' : 'Item code'}>{g.itemCode}</Fact>
            <Fact label="Sales orders">{isSofa ? null : dates.orders.join(', ')}</Fact>
            <Fact label="Customers">{customers.join(', ')}</Fact>
            <Fact label="States">{distinctLineValues(g, (l) => myStateLabel(l.customerState)).join(', ')}</Fact>
            <Fact label="Qty needed">{fmtQty(g.qtyNeeded)}</Fact>
            <Fact label="Stock">{fmtQty(g.stock)}</Fact>
            <Fact label="PO outstanding">{fmtQty(g.poOutstanding)}</Fact>
            <Fact label="Shortage">{fmtQty(g.shortage)}</Fact>
            <Fact label="Supplier">{supplier}</Fact>
            <Fact label="Transfer">{transferCell}</Fact>
          </dl>
          {transferPanels.map((p) => <div key={p.key} className="overflow-x-auto">{p.caption}</div>)}
          {g.variants.map((sku) => (
            <div key={rowKey(sku)} className="flex flex-col gap-2">
              {g.variants.length > 1 && (
                <p className="mt-1 text-[13px] font-semibold">
                  {sku.variantLabel ?? sku.itemCode}
                  <span className="block font-normal text-ink-secondary">
                    Need {fmtQty(sku.qtyNeeded)} · Stock {fmtQty(sku.stock)} · On order {fmtQty(sku.poOutstanding)} · Short {fmtQty(sku.shortage)}
                  </span>
                </p>
              )}
              {sku.lines.map((line, i) => <OrderLine key={`${line.soItemId || line.soDocNo}|${i}`} sku={sku} line={line} controls={controls} />)}
            </div>
          ))}
          {riders.length > 0 && (
            <>
              <p className="text-[13px] font-semibold">Accessories on this order (sofa cover, pillow), ordered with the sofa</p>
              {riders.map(({ sku, line }, i) => (
                <dl key={`${line.soItemId}|${i}`} className="rounded-md border border-border p-2.5 text-[13px]">
                  <Fact label="Accessory">{sku.itemCode}{sku.description ? ` · ${sku.description}` : ''}</Fact>
                  <Fact label="Short">{fmtQty(line.shortageQty)}</Fact>
                  <Fact label="Delivery date">{line.deliveryDate ? fmtDate(line.deliveryDate) : 'No delivery date'}</Fact>
                  <Fact label="Supplier">{(sku.suppliers.find((s) => s.isMain) ?? sku.suppliers.at(0))?.name ?? 'No supplier set up'}</Fact>
                </dl>
              ))}
            </>
          )}
        </div>
      )}
    </li>
  );
}

export type MrpPhoneFilters = {
  dateBasis: DateBasis; dateFrom: string; dateTo: string; onDateBasis: (b: DateBasis) => void; onRange: (from: string, to: string) => void;
  warehouses: readonly MrpWarehouse[]; warehouseIds: readonly string[]; onWarehouses: (ids: string[]) => void;
  showUndated: boolean; onShowUndated: (v: boolean) => void;
  hideStockCheck: boolean; onHideStockCheck: (v: boolean) => void; stockCheckLines: number; onEditList: (() => void) | null;
  transferFromAll: boolean | null; onTransferFromAll: (v: boolean) => void;
  poMode: 'combined' | 'per-so'; onPoMode: (v: 'combined' | 'per-so') => void;
};

function FilterSheet({ f, today, rows, onClose }: { f: MrpPhoneFilters; today: string; rows: number; onClose: () => void }) {
  const preset = activePreset(f.dateFrom, f.dateTo, today);
  const on = new Set(f.warehouseIds);
  const head = 'text-[12px] font-bold text-ink-muted';
  const row = 'flex min-h-11 items-center gap-3 text-[14px]';
  const clear = () => {
    f.onRange('', ''); f.onDateBasis('delivery'); f.onWarehouses([]); f.onShowUndated(false); f.onHideStockCheck(true); f.onPoMode('combined');
    if (f.transferFromAll) f.onTransferFromAll(false);
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-end bg-black/40" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Filter" className="flex max-h-[85vh] w-full flex-col rounded-t-2xl bg-surface" onClick={(e) => e.stopPropagation()}>
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4">
          <span className={head}>Which date</span>
          <div className="grid grid-cols-2 gap-2">
            {DATE_BASES.map((b) => <button key={b.value} type="button" aria-pressed={f.dateBasis === b.value} className={CHIP(f.dateBasis === b.value)} onClick={() => f.onDateBasis(b.value)}>{b.label}</button>)}
          </div>
          <div className="flex flex-wrap gap-2">
            {DATE_PRESETS.map((p) => <button key={p.key} type="button" aria-pressed={preset === p.key} className={CHIP(preset === p.key)} onClick={() => { const r = presetRange(p.key, today); f.onRange(r.from, r.to); }}>{p.label}</button>)}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">From<DateField value={f.dateFrom} onChange={(v) => f.onRange(v, f.dateTo)} aria-label="From date" /></label>
            <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">To<DateField value={f.dateTo} onChange={(v) => f.onRange(f.dateFrom, v)} aria-label="To date" /></label>
          </div>
          {f.warehouses.length > 0 && <span className={head}>Warehouse (none ticked shows all)</span>}
          {groupWarehouses(f.warehouses, '').map((g) => (
            <div key={g.title}>
              <span className="text-[11px] text-ink-muted">{g.title}</span>
              {g.items.map((w) => (
                <label key={w.id} className={row}>
                  <input type="checkbox" className={TICK} checked={on.has(w.id)} onChange={() => f.onWarehouses(on.has(w.id) ? f.warehouseIds.filter((x) => x !== w.id) : [...f.warehouseIds, w.id])} />
                  {w.code}
                </label>
              ))}
            </div>
          ))}
          <span className={head}>Orders</span>
          <label className={row}><input type="checkbox" className={TICK} checked={f.showUndated} onChange={(e) => f.onShowUndated(e.target.checked)} />Show orders with no delivery date</label>
          <label className={row}><input type="checkbox" className={TICK} checked={f.hideStockCheck} onChange={(e) => f.onHideStockCheck(e.target.checked)} />Hide stock-check orders ({f.stockCheckLines})</label>
          {f.onEditList && <button type="button" className={`${BTN} self-start`} onClick={() => { onClose(); f.onEditList?.(); }}>Edit list</button>}
          {f.transferFromAll !== null && (
            <>
              <span className={head}>Transfer sources</span>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" aria-pressed={!f.transferFromAll} className={CHIP(!f.transferFromAll)} onClick={() => f.onTransferFromAll(false)}>Warehouse only</button>
                <button type="button" aria-pressed={f.transferFromAll} className={CHIP(f.transferFromAll)} onClick={() => f.onTransferFromAll(true)}>All locations</button>
              </div>
            </>
          )}
          <span className={head}>Purchase orders</span>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" aria-pressed={f.poMode === 'combined'} className={CHIP(f.poMode === 'combined')} onClick={() => f.onPoMode('combined')}>Combined</button>
            <button type="button" aria-pressed={f.poMode === 'per-so'} className={CHIP(f.poMode === 'per-so')} onClick={() => f.onPoMode('per-so')}>Per sales order</button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 border-t border-border p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          <button type="button" className={BTN} onClick={clear}>Clear</button>
          <button type="button" className={`${BTN} border-primary bg-primary text-white`} onClick={onClose}>Show {rows} {rows === 1 ? 'row' : 'rows'}</button>
        </div>
      </div>
    </div>
  );
}

export type MrpPhoneProps = {
  tabs: Array<{ value: string; label: string; toOrder: number | null }>;
  view: string;
  onView: (v: string) => void;
  computedAt: string | null;
  refreshing: boolean;
  onRefresh: () => void;
  transferNote: string | null;
  search: string;
  onSearch: (v: string) => void;
  today: string;
  filters: MrpPhoneFilters;
  onlyShort: boolean;
  onOnlyShort: (v: boolean) => void;
  counts: { toOrder: number; all: number };
  loading: boolean;
  error: string | null;
  emptyText: string;
  cards: MrpPhoneCardProps[];
  menu: Array<{ label: string; onSelect: () => void; disabled: boolean }>;
  tickableCount: number;
  pickedCount: number;
  onTickAll: () => void;
  proceeding: boolean;
  onProceed: () => void;
  transferCount: number;
  onTransfers: () => void;
};

export function MrpPhone(p: MrpPhoneProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const f = p.filters;
  const filtersOn = [Boolean(f.dateFrom || f.dateTo), f.warehouseIds.length > 0, f.showUndated, !f.hideStockCheck, Boolean(f.transferFromAll), f.poMode === 'per-so'].filter(Boolean).length;
  return (
    <div className="flex flex-col gap-2.5" data-testid="mrp-phone">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <h1 className="text-[20px] font-bold text-ink">MRP</h1>
          <p className="text-[12px] text-ink-muted">
            {p.computedAt ? `Calculated ${fmtDateTime(p.computedAt)} · ` : ''}
            <button type="button" className="min-h-11 font-semibold text-primary" onClick={p.onRefresh} disabled={p.refreshing}>{p.refreshing ? 'Refreshing...' : 'Refresh'}</button>
          </p>
        </div>
        <button type="button" className={`${BTN} min-w-11`} aria-label="More" aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)}><MoreHorizontal size={18} /></button>
      </div>
      {menuOpen && (
        <div className="flex flex-col rounded-lg border border-border bg-surface p-1">
          {p.menu.map((m) => (
            <button key={m.label} type="button" disabled={m.disabled} className="min-h-11 rounded-md px-3 text-left text-[14px] disabled:opacity-50"
              onClick={() => { setMenuOpen(false); m.onSelect(); }}>{m.label}</button>
          ))}
        </div>
      )}
      {p.transferNote && <p className="text-[12.5px] text-ink-secondary">{p.transferNote}</p>}
      <div className="no-scrollbar -mx-3 flex overflow-x-auto border-b border-border px-3" role="tablist">
        {p.tabs.map((t) => (
          <button key={t.value} type="button" role="tab" aria-selected={p.view === t.value} onClick={() => p.onView(t.value)}
            className={`min-h-11 shrink-0 whitespace-nowrap border-b-2 px-3 text-[13px] font-semibold ${p.view === t.value ? 'border-primary text-primary' : 'border-transparent text-ink-secondary'}`}>
            {t.label}{t.toOrder ? <span className="ml-1.5 rounded-full bg-err-bg px-1.5 text-[11px] text-err">{t.toOrder}</span> : null}
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <label className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-surface px-3">
          <Search size={15} className="shrink-0 text-ink-muted" aria-hidden="true" />
          <input type="search" value={p.search} onChange={(e) => p.onSearch(e.target.value)} aria-label="Search MRP rows" placeholder="Code, order, customer" className="min-w-0 flex-1 bg-transparent text-[16px] outline-none" />
          {p.search && <button type="button" aria-label="Clear search" className="min-h-11 px-1" onClick={() => p.onSearch('')}><X size={15} /></button>}
        </label>
        <button type="button" className={BTN} onClick={() => setFiltersOpen(true)}><SlidersHorizontal size={15} />Filter{filtersOn > 0 ? ` · ${filtersOn}` : ''}</button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" aria-pressed={p.onlyShort} className={CHIP(p.onlyShort)} onClick={() => p.onOnlyShort(true)}>To order {p.counts.toOrder}</button>
        <button type="button" aria-pressed={!p.onlyShort} className={CHIP(!p.onlyShort)} onClick={() => p.onOnlyShort(false)}>All {p.counts.all}</button>
        {p.tickableCount > 0 && (
          <button type="button" className="ml-auto min-h-11 px-2 text-[13px] font-semibold text-primary" onClick={p.onTickAll}>
            {p.pickedCount === p.tickableCount ? 'Untick all' : 'Tick all'}
          </button>
        )}
      </div>
      {p.error ? <p className="rounded-md bg-err-bg p-3 text-[13px] text-err">{p.error}</p>
        : p.loading ? <p className="p-3 text-[13px] text-ink-muted">Loading...</p>
        : p.cards.length === 0 ? <p className="p-3 text-[13px] text-ink-muted">{p.emptyText}</p>
        : <ul className="flex flex-col gap-2.5">{p.cards.map((c) => <MrpPhoneCard key={c.group.groupKey} {...c} />)}</ul>}
      <div className="sticky bottom-0 z-10 -mx-3 flex gap-2 border-t border-border bg-surface p-3">
        <button type="button" className={`${BTN} flex-1 border-primary bg-primary text-white`} disabled={p.proceeding || p.pickedCount === 0} onClick={p.onProceed}>
          {p.proceeding ? 'Processing...' : p.pickedCount > 0 ? `Proceed PO (${p.pickedCount})` : 'Tick what to order'}
        </button>
        {p.transferCount > 0 && <button type="button" className={BTN} onClick={p.onTransfers}>Transfers ({p.transferCount})</button>}
      </div>
      {filtersOpen && <FilterSheet f={f} today={p.today} rows={p.cards.length} onClose={() => setFiltersOpen(false)} />}
    </div>
  );
}
