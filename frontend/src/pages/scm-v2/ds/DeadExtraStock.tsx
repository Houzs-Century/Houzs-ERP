import { useCallback, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@2990s/design-system';
import { PageHeader } from '../../../components/Layout';
import { DataTable } from '../../../components/DataTable';
import type { Column } from '../../../components/dataTableTypes';
import { Modal } from '../../../vendor/scm/components/Modal';
import { LineRackSelect } from '../../../vendor/scm/components/LineRackSelect';
import { useNotify } from '../../../vendor/scm/components/NotifyDialog';
import { variantKeyLabel } from '../../../vendor/scm/lib/variant-key-label';
import { compactVariant } from '../../../vendor/scm/lib/ds-variant-rows';
import { primaryWhy, whyShort, whyTooltip } from '../../../vendor/scm/lib/dead-stock-why-label';
import { useCreateStockTransfer } from '../../../vendor/scm/lib/stock-queries';
import { authedFetch } from '../../../vendor/scm/lib/authed-fetch';
import { todayMyt } from '../../../vendor/scm/lib/dates';
import { useDeadPieces, useDsTags, useDsChangeRack, fmtSen, fmtCount, pieceNumberLabel, conditionLabel, type DeadPiece, type DsTag, type DeadWhy } from '../../../vendor/scm/lib/dead-stock-queries';
import { writeLineExportFile, type LineExportMatrix } from '../../../components/dataTableLineExport';
import { useDsPrint } from '../../../vendor/scm/lib/ds-print';
import { mrpViews, rowBelongsToView } from '../mrp-views';
import { ConditionChip, DsLink, WhyCell } from './DsActions';
import { DeadStockRowActions, canFillVariant, type DeadRow, type RowTransfer } from './DeadStockRowActions';
import { FillVariantDialog } from './FillVariantDialog';
import { useApproveMrpTransfers, useMrpTransferSuggestions } from '../../../vendor/scm/lib/mrp-transfer-queries';
import { useWarehouses } from '../../../vendor/scm/lib/inventory-queries';
import styles from '../SalesOrderDetail.module.css';

type Row = DeadRow;

const rowValue = (r: Row): number => (r.kind === 'piece'
  ? (r.p.unitCostSen ?? 0) * r.p.qty
  : r.t.status === 'SHIPPED' ? 0 : (r.t.unitCostSen ?? 0) * Math.max(0, r.t.onHand));
const rowQty = (r: Row): number => (r.kind === 'piece' ? r.p.qty : r.t.status === 'SHIPPED' ? 0 : Math.max(0, r.t.onHand));
const rowCategory = (r: Row): string | null => (r.kind === 'piece' ? r.p.category : r.t.category);
const rowStatus = (r: Row): string => (r.kind === 'piece' ? 'NO NUMBER' : r.t.status);
const rowKey = (r: Row): string => (r.kind === 'piece' ? `p:${r.p.key}` : `d:${r.t.dsNo}`);
const rowItem = (r: Row) => (r.kind === 'piece' ? r.p : r.t);
const rowRack = (r: Row): string | null => (r.kind === 'piece' ? r.p.racks.join(', ') || null : r.t.rackLabel && r.t.rackLabel !== '-' ? r.t.rackLabel : null);
const rowNumber = (r: Row): string => (r.kind === 'piece' ? pieceNumberLabel(r.p) : r.t.dsNo);

const STATUS_TONE: Record<string, string> = {
  'NO NUMBER': 'bg-slate-100 text-slate-700 border-slate-200',
  FREE: 'bg-sky-50 text-sky-700 border-sky-200',
  MATCHED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  SHIPPED: 'bg-zinc-100 text-zinc-500 border-zinc-200',
};
const Pill = ({ s }: { s: string }) => (
  <span className={`inline-block whitespace-nowrap rounded-full border px-2 py-px text-[11px] font-semibold ${STATUS_TONE[s] ?? STATUS_TONE['NO NUMBER']}`}>{s === 'NO NUMBER' ? 'No number' : s.charAt(0) + s.slice(1).toLowerCase()}</span>
);

/** PURE. Group the ticked unnumbered pieces by warehouse: one same-warehouse
 *  stock transfer per group gives them their DS numbers. */
export function assignGroups(pieces: readonly DeadPiece[], rackOf: (key: string) => string | null) {
  const by = new Map<string, DeadPiece[]>();
  for (const p of pieces) by.set(p.warehouseId, [...(by.get(p.warehouseId) ?? []), p]);
  return [...by].map(([warehouseId, ps]) => ({
    warehouseId,
    items: ps.map((p) => ({
      itemCode: p.itemCode, productName: p.productName ?? undefined, variantKey: p.variantKey, qty: p.qty,
      batchNo: p.batchNo ?? undefined, rackId: rackOf(p.key), giveDs: true,
    })),
  }));
}

/** PURE. The rows on screen as a spreadsheet, values in ringgit. */
export function exportMatrix(rows: readonly Row[], whyOf: (r: Row) => string): LineExportMatrix {
  return {
    header: ['Number', 'Was batch', 'Item', 'Name', 'Category', 'Variant', 'Warehouse', 'Rack', 'Qty', 'Value (RM)', 'Status', 'Condition', 'Why dead', 'Sales order', 'Delivery order'],
    formats: ['text', 'text', 'text', 'text', 'text', 'text', 'text', 'text', 'number', 'money', 'text', 'text', 'text', 'text', 'text'],
    body: rows.map((r) => (r.kind === 'piece'
      ? [pieceNumberLabel(r.p), null, r.p.itemCode, r.p.productName, r.p.category, variantKeyLabel(r.p.variantKey, '(no variant)'), r.p.warehouseCode,
        r.p.racks.join(', ') || null, r.p.qty, ((r.p.unitCostSen ?? 0) * r.p.qty) / 100, 'NO NUMBER', null, whyOf(r), r.p.wanted.map((w) => w.soDocNo).join(', ') || null, null]
      : [r.t.dsNo, r.t.sourceBatchNo, r.t.itemCode, r.t.productName, r.t.category, variantKeyLabel(r.t.variantKey, '(no variant)'), r.t.warehouseCode,
        r.t.rackLabel, Math.max(0, r.t.onHand), r.t.unitCostSen == null ? null : (r.t.unitCostSen * Math.max(0, r.t.onHand)) / 100, r.t.status,
        conditionLabel(r.t.condition), whyOf(r), r.t.soDocNo, r.t.doNo])),
  };
}

const muted = 'block truncate text-[11px] leading-tight text-ink-muted';
const oneLine = 'block truncate';

/** Dead & Extra Stock (owner 2026-12-15): every dead piece, numbered or not, in one table. */
export function DeadExtraStock() {
  const navigate = useNavigate();
  const notify = useNotify();
  const [params, setParams] = useSearchParams();
  const flag = params.get('flag');
  const cat = params.get('cat') ?? 'all';
  const qRaw = params.get('q') ?? '';
  const q = qRaw.trim().toLowerCase();
  const setParam = useCallback((k: string, v: string | null) => {
    setParams((cur) => {
      const next = new URLSearchParams(cur);
      if (v == null || v === '' || v === 'all') next.delete(k); else next.set(k, v);
      return next;
    }, { replace: true });
  }, [setParams]);

  const piecesQ = useDeadPieces();
  const tagsQ = useDsTags(null);
  const views = useMemo(() => mrpViews(), []);
  const dsPrint = useDsPrint();
  const createTransfer = useCreateStockTransfer();

  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [assignOpen, setAssignOpen] = useState<DeadPiece[] | null>(null);
  const [racks, setRacks] = useState<Record<string, string | null>>({});
  const [assigning, setAssigning] = useState(false);
  const [rackOpen, setRackOpen] = useState(false);
  const [bulkRack, setBulkRack] = useState<Record<string, string | null>>({});
  const [movingRacks, setMovingRacks] = useState(false);
  const [fill, setFill] = useState<DeadPiece | null>(null);
  const [shown, setShown] = useState<Row[] | null>(null);
  const changeRack = useDsChangeRack();

  const all: Row[] = useMemo(() => [
    ...(piecesQ.data?.pieces ?? []).map((p): Row => ({ kind: 'piece', p })),
    ...(tagsQ.data ?? []).filter((t) => t.status !== 'VOID').map((t): Row => ({ kind: 'ds', t })),
  ], [piecesQ.data, tagsQ.data]);

  const weekAgo = todayMyt(-7);
  const extraOf = useCallback((r: Row): { why: DeadWhy[]; wanted: DeadPiece['wanted'] } => (r.kind === 'piece'
    ? { why: r.p.why, wanted: r.p.wanted }
    : piecesQ.data?.ds[r.t.dsNo] ?? { why: [], wanted: [] }), [piecesQ.data]);
  const isNew = (r: Row) => r.kind === 'piece' && !!r.p.firstSeen && r.p.firstSeen >= weekAgo;
  const isWanted = useCallback((r: Row) => (r.kind === 'piece' || r.t.status === 'FREE') && extraOf(r).wanted.length > 0, [extraOf]);
  const transfersQ = useMrpTransferSuggestions(false);
  const approve = useApproveMrpTransfers();
  const whs = useWarehouses();
  const whCode = useCallback((id: string | null) => (id ? whs.data?.find((w) => w.id === id)?.code ?? null : null), [whs.data]);

  const transferFor = useCallback((p: DeadPiece): RowTransfer | null => {
    if (!transfersQ.data?.enabled) return null;
    for (const sug of transfersQ.data.skus) {
      if (sug.itemCode !== p.itemCode || sug.variantKey !== p.variantKey) continue;
      const src = sug.sources.find((x) => x.warehouseId === p.warehouseId && x.suggestedQty > 0);
      if (!src) continue;
      const qty = Math.min(src.suggestedQty, p.qty);
      const to = sug.toWarehouseCode ?? 'warehouse';
      const so = sug.lines[0]?.soDocNo ?? 'order';
      return {
        label: `Transfer to ${to} for ${so}`,
        title: `Creates the stock transfer to ${to} for ${so}, the same way MRP's Approve does`,
        busy: approve.isPending,
        run: () => approve.mutate({ moves: [{ suggestionId: sug.id, fromWarehouseId: p.warehouseId, qty }], sofaSets: [], notes: `Dead stock to ${to} for ${sug.lines.map((l) => l.soDocNo).join(', ')}`, transferDate: todayMyt() }, {
          onSuccess: (res) => {
            if (res.created[0]) navigate(`/scm/stock-transfers/${res.created[0].id}`);
            else void notify({ title: 'The transfer was not created', body: res.failed.map((f) => f.error).join('\n'), tone: 'error' });
          },
        }),
      };
    }
    return null;
  }, [transfersQ.data, approve, navigate, notify]);

  const matchQ = (r: Row) => {
    if (!q) return true;
    const hay = r.kind === 'piece'
      ? [r.p.itemCode, r.p.productName, r.p.batchNo, r.p.warehouseCode, r.p.variantKey, ...r.p.racks, ...r.p.wanted.map((w) => w.soDocNo)]
      : [r.t.dsNo, r.t.itemCode, r.t.productName, r.t.sourceBatchNo, r.t.soDocNo, r.t.doNo, r.t.warehouseCode, r.t.rackLabel, r.t.variantKey];
    return hay.some((x) => (x ?? '').toLowerCase().includes(q));
  };
  const inCat = (r: Row) => cat === 'all' || views.some((v) => v.value === cat && rowBelongsToView(v, rowCategory(r)));
  const searched = all.filter(matchQ);
  const catRows = searched.filter(inCat);
  const rows = catRows.filter((r) => (flag === 'new' ? isNew(r) : flag === 'wanted' ? isWanted(r) : true));

  const pcs = (rs: readonly Row[]) => rs.reduce((n, r) => n + rowQty(r), 0);
  const catTabs = [
    { value: 'all', label: 'All', n: pcs(searched) },
    ...views.map((v) => ({ value: v.value, label: v.label, n: pcs(searched.filter((r) => rowBelongsToView(v, rowCategory(r)))) })).filter((t) => t.n > 0 || t.value === cat),
  ];
  const none = catRows.filter((r) => r.kind === 'piece');
  const free = catRows.filter((r) => r.kind === 'ds' && r.t.status === 'FREE');
  const matched = catRows.filter((r) => r.kind === 'ds' && r.t.status === 'MATCHED');
  const kpis: Array<[string, string, string | null]> = [
    ['No DS number yet', `${fmtCount(pcs(none))} pcs`, `${fmtCount(none.length)} lines`],
    ['DS free', `${fmtCount(pcs(free))} pcs`, fmtSen(free.reduce((n, r) => n + rowValue(r), 0))],
    ['DS matched to SO', `${fmtCount(pcs(matched))} pcs`, fmtSen(matched.reduce((n, r) => n + rowValue(r), 0))],
    ['Value on hand', fmtSen(catRows.reduce((n, r) => n + rowValue(r), 0)), `${fmtCount(pcs(catRows))} pcs`],
  ];
  const newRows = catRows.filter(isNew);
  const wantedRows = catRows.filter(isWanted);

  const tickedRows = all.filter((r) => ticked.has(rowKey(r)));
  const tickedPieceRows = tickedRows.flatMap((r) => (r.kind === 'piece' && !r.p.consignment ? [r.p] : []));
  const tickedDsRows = tickedRows.flatMap((r) => (r.kind === 'ds' ? [r.t] : []));

  const openAssign = useCallback((ps: DeadPiece[]) => {
    if (!ps.length) { void notify({ title: 'Tick at least one piece with no DS number first.', tone: 'error' }); return; }
    setRacks({});
    setAssignOpen(ps);
  }, [notify]);

  const confirmAssign = async () => {
    if (!assignOpen) return;
    setAssigning(true);
    const made: string[] = [];
    try {
      for (const g of assignGroups(assignOpen, (k) => racks[k] ?? null)) {
        // eslint-disable-next-line no-await-in-loop -- one transfer per warehouse, in order, so a failure stops the rest
        const res = await createTransfer.mutateAsync({
          fromWarehouseId: g.warehouseId, toWarehouseId: g.warehouseId, transferDate: todayMyt(), needsDelivery: false,
          notes: 'DS numbers from Dead & Extra Stock', items: g.items,
        });
        made.push(res.id);
      }
      setAssignOpen(null);
      setTicked(new Set());
      const tags = (await Promise.all(made.map((id) => authedFetch<{ tags: DsTag[] }>(`/dead-stock/tags?doc=${encodeURIComponent(id)}`).then((r) => r.tags)))).flat();
      void dsPrint.print(tags);
    } catch (e) {
      void notify({ title: 'DS numbers were not given', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' });
    } finally {
      setAssigning(false);
    }
  };

  const movable = tickedDsRows.filter((t) => t.onHand > 0 && t.warehouseId);
  const rackGroups = [...new Set(movable.map((t) => t.warehouseId as string))];
  const saveBulkRack = async () => {
    setMovingRacks(true);
    const failed: string[] = [];
    for (const t of movable) {
      const to = bulkRack[t.warehouseId as string] ?? null;
      if (!to || to === t.rackId) continue;
      try {
        // eslint-disable-next-line no-await-in-loop -- one rack move per piece, in order, each written to the rack ledger
        await changeRack.mutateAsync({ dsNo: t.dsNo, rackId: to });
      } catch {
        failed.push(t.dsNo);
      }
    }
    setMovingRacks(false);
    if (failed.length) { void notify({ title: 'Some racks were not changed', body: failed.join(', '), tone: 'error' }); return; }
    setRackOpen(false);
  };
  const whyText = (r: Row) => whyTooltip(extraOf(r).why).replace(/\n/g, '; ');
  const exportView = () => void writeLineExportFile(exportMatrix(shown ?? rows, whyText), 'Dead stock', `dead-extra-stock-${todayMyt()}.xlsx`,
    [`Dead & Extra Stock, ${todayMyt()}`, `Category ${cat}${flag ? `, ${flag}` : ''}${q ? `, search "${q}"` : ''}`]);

  const columns = useMemo((): Column<Row>[] => [
    {
      key: 'number', label: 'Number', width: '128px',
      getValue: rowNumber,
      render: (r) => (r.kind === 'piece'
        ? <span className={`${oneLine} font-mono text-[12px]`} title={r.p.consignment ? 'Consignment stock' : undefined}>{pieceNumberLabel(r.p)}{r.p.consignment ? ' (C)' : ''}</span>
        : (
          <span className="block leading-tight">
            <span className={`${oneLine} text-[12px]`}><DsLink dsNo={r.t.dsNo} /></span>
            {r.t.sourceBatchNo && <span className={muted} title={`was ${r.t.sourceBatchNo}`}>was {r.t.sourceBatchNo}</span>}
          </span>
        )),
    },
    {
      key: 'item', label: 'Item', width: '160px',
      getValue: (r) => rowItem(r).itemCode,
      searchValue: (r) => `${rowItem(r).itemCode} ${rowItem(r).productName ?? ''}`,
      render: (r) => (
        <span className="block leading-tight" title={`${rowItem(r).itemCode}${rowItem(r).productName ? ` - ${rowItem(r).productName}` : ''}`}>
          <span className={`${oneLine} font-mono text-[12px]`}>{rowItem(r).itemCode}</span>
          {rowItem(r).productName && <span className={muted}>{rowItem(r).productName}</span>}
        </span>
      ),
    },
    {
      key: 'variant', label: 'Variant', width: '160px',
      getValue: (r) => compactVariant(rowItem(r).variantKey) || '-',
      exportValue: (r) => variantKeyLabel(rowItem(r).variantKey, ''),
      render: (r) => {
        const full = variantKeyLabel(rowItem(r).variantKey, '');
        const short = compactVariant(rowItem(r).variantKey);
        const chip = r.kind === 'piece' && canFillVariant(r.p);
        return (
          <span className="inline-flex max-w-full items-center gap-1" title={full || undefined}>
            {chip && (
              <button type="button" onClick={(e) => { e.stopPropagation(); setFill(r.p); }} title="No variant keyed, so no order can take it. Click to fill the variant."
                className="shrink-0 whitespace-nowrap rounded-full border border-amber-300 bg-amber-50 px-1.5 text-[10.5px] font-semibold text-amber-800 hover:bg-amber-100">
                No variant
              </button>
            )}
            {short || !chip ? (
              <span className="min-w-0">
                <span className={`${oneLine} [.whitespace-normal_&]:hidden`}>{short || '-'}</span>
                <span className="hidden [.whitespace-normal_&]:inline">{full || '-'}</span>
              </span>
            ) : null}
          </span>
        );
      },
    },
    {
      key: 'warehouse', label: 'Warehouse', width: '92px',
      getValue: (r) => (r.kind === 'piece' ? r.p.warehouseCode : r.t.warehouseCode ?? '-'),
      render: (r) => <span className={oneLine}>{r.kind === 'piece' ? r.p.warehouseCode : r.t.warehouseCode ?? '-'}</span>,
    },
    {
      key: 'rack', label: 'Rack', width: '76px',
      getValue: (r) => rowRack(r) ?? 'No rack',
      render: (r) => (rowRack(r) ? <span className={`${oneLine} font-semibold`} title={rowRack(r) ?? undefined}>{rowRack(r)}</span> : <span className="text-ink-muted">No rack</span>),
    },
    {
      key: 'qty', label: 'Qty', width: '52px', align: 'right', filterType: 'number',
      getValue: rowQty, numberValue: rowQty,
      render: (r) => rowQty(r),
      total: (rs) => fmtCount(pcs(rs)),
    },
    {
      key: 'value', label: 'Value', width: '96px', align: 'right', filterType: 'number', exportFormat: 'money',
      getValue: rowValue, numberValue: (r) => rowValue(r) / 100, exportValue: (r) => rowValue(r) / 100,
      render: (r) => <span className="whitespace-nowrap">{fmtSen(rowValue(r))}</span>,
      total: (rs) => fmtSen(rs.reduce((n, r) => n + rowValue(r), 0)),
    },
    {
      key: 'idle', label: 'Idle days', width: '62px', align: 'right', filterType: 'number',
      getValue: (r) => (r.kind === 'piece' ? r.p.idleDays : null), numberValue: (r) => (r.kind === 'piece' ? r.p.idleDays : null),
      render: (r) => (r.kind === 'piece' && r.p.idleDays != null ? r.p.idleDays : '-'),
    },
    {
      key: 'status', label: 'Status', width: '92px',
      getValue: rowStatus,
      filterLabel: (v) => (v === 'NO NUMBER' ? 'No number' : v.charAt(0) + v.slice(1).toLowerCase()),
      render: (r) => <Pill s={rowStatus(r)} />,
    },
    {
      key: 'condition', label: 'Condition', width: '96px',
      getValue: (r) => (r.kind === 'ds' ? conditionLabel(r.t.condition) : '-'),
      render: (r) => (r.kind === 'ds' ? <ConditionChip condition={r.t.condition} /> : <span className="text-ink-muted">-</span>),
    },
    {
      key: 'why', label: 'Why dead', width: '150px',
      getValue: (r) => { const p = primaryWhy(extraOf(r).why).primary; return p ? whyShort(p.cause) : '-'; },
      exportValue: whyText,
      render: (r) => <WhyCell why={extraOf(r).why} />,
    },
    {
      key: 'so', label: 'Sales order', width: '118px',
      getValue: (r) => (r.kind === 'ds' && r.t.soDocNo ? r.t.soDocNo : extraOf(r).wanted[0]?.soDocNo ?? '-'),
      render: (r) => {
        if (r.kind === 'ds' && r.t.soDocNo) return <span className={`${oneLine} font-mono text-[12px]`}>{r.t.soDocNo}{r.t.matchedBy === 'hand' ? ' (hand)' : ''}</span>;
        const w = isWanted(r) ? extraOf(r).wanted : [];
        if (!w.length) return <span className="text-ink-muted">-</span>;
        const elsewhere = r.kind === 'piece' && w[0]!.warehouseId && w[0]!.warehouseId !== r.p.warehouseId;
        return (
          <span className="block leading-tight" title={w.map((x) => x.soDocNo).join(', ')}>
            <span className={`${oneLine} text-[11px] font-bold text-orange-700`}>WANTED</span>
            <span className={`${oneLine} font-mono text-[11px]`}>{w[0]!.soDocNo}{w.length > 1 ? ` +${w.length - 1}` : ''}{elsewhere ? ` (${whCode(w[0]!.warehouseId) ?? 'other wh'})` : ''}</span>
          </span>
        );
      },
    },
    {
      key: 'do', label: 'Delivery order', width: '118px', defaultHidden: true,
      getValue: (r) => (r.kind === 'ds' ? r.t.doNo ?? '-' : '-'),
      render: (r) => <span className={`${oneLine} font-mono text-[12px]`}>{r.kind === 'ds' ? r.t.doNo ?? '-' : '-'}</span>,
    },
    {
      key: 'category', label: 'Category', width: '100px', defaultHidden: true,
      getValue: (r) => rowCategory(r) ?? '-',
      render: (r) => rowCategory(r) ?? '-',
    },
    {
      key: 'actions', label: '', width: '112px', align: 'right', disableSort: true, disableFilter: true, canHide: false,
      exportValue: () => null,
      render: (r) => (
        <DeadStockRowActions row={r} wanted={isWanted(r)} transfer={r.kind === 'piece' ? transferFor(r.p) : null}
          onGiveDs={(p) => openAssign([p])} onFill={setFill} />
      ),
    },
  ], [extraOf, isWanted, transferFor, openAssign, whCode]);

  const tabCls = (active: boolean) => (active
    ? 'relative -mb-px flex items-center gap-2 whitespace-nowrap border-b-2 border-primary px-4 py-2.5 text-[12px] font-semibold text-primary transition-colors'
    : 'relative -mb-px flex items-center gap-2 whitespace-nowrap border-b-2 border-transparent px-4 py-2.5 text-[12px] font-semibold text-ink-secondary transition-colors hover:text-ink');
  const chipCls = (active: boolean) => `rounded-full border px-3 py-1 text-[12px] font-semibold whitespace-nowrap ${active ? 'border-primary bg-primary-soft text-primary' : 'border-border bg-surface text-ink-secondary hover:text-ink'}`;

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Inventory"
        title="Dead & Extra Stock"
        actions={(
          <div className={styles.actions}>
            <Button variant="ghost" size="md" onClick={() => navigate('/scm/stock-adjustments/new?mode=addstock')}>Add stock</Button>
            <Button variant="primary" size="md" onClick={() => openAssign(tickedPieceRows)}>
              Auto assign DS number{tickedPieceRows.length ? ` (${tickedPieceRows.reduce((n, p) => n + p.qty, 0)} pcs)` : ''}
            </Button>
          </div>
        )}
      />

      <div className="no-scrollbar -mx-4 flex items-center gap-1 overflow-x-auto border-b border-border px-4 sm:mx-0 sm:px-0 [&>*]:shrink-0" role="tablist" aria-label="Category">
        {catTabs.map((t) => (
          <button key={t.value} type="button" role="tab" aria-selected={cat === t.value} className={tabCls(cat === t.value)} onClick={() => setParam('cat', t.value)}>
            {t.label}
            <span className={`rounded-full px-1.5 text-[10.5px] font-semibold ${cat === t.value ? 'bg-primary-soft text-primary' : 'bg-bg text-ink-muted'}`}>{fmtCount(t.n)}</span>
          </button>
        ))}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 'var(--space-3)' }}>
        {kpis.map(([k, v, sub]) => (
          <div key={k} className={styles.card} style={{ padding: 'var(--space-3)', minWidth: 0 }}>
            <div style={{ fontSize: 'var(--fs-11)', letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--fg-muted)' }}>{k}</div>
            <div style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.3, overflowWrap: 'anywhere' }}>{v}</div>
            {sub && <div style={{ fontSize: 'var(--fs-12, 12px)', color: 'var(--fg-muted)' }}>{sub}</div>}
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={chipCls(flag === 'new')} onClick={() => setParam('flag', flag === 'new' ? null : 'new')}>
          New this week · {fmtCount(newRows.length)} lines
        </button>
        <button type="button" className={chipCls(flag === 'wanted')} onClick={() => setParam('flag', flag === 'wanted' ? null : 'wanted')}>
          Now wanted by an order · {fmtCount(wantedRows.length)}
        </button>
      </div>

      <DataTable<Row>
        tableId="dead-extra-stock"
        documentLabel="Dead & Extra Stock"
        rows={rows}
        loading={piecesQ.isLoading || tagsQ.isLoading}
        error={piecesQ.error ? (piecesQ.error as Error).message : null}
        columns={columns}
        getRowKey={rowKey}
        defaultSort={(a, b) => rowValue(b) - rowValue(a)}
        emptyLabel="Nothing here."
        search={{ value: qRaw, onChange: (v) => setParam('q', v), placeholder: 'DS number, batch, item, SO, rack', scope: 'server', totalRecords: rows.length }}
        onFilteredRowsChange={setShown}
        onExport={exportView}
        exportName="dead-extra-stock"
        selection={{
          selectedIds: ticked,
          onToggle: (id) => setTicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; }),
          onToggleAll: (keys, allSelected) => setTicked((s) => { const n = new Set(s); for (const k of keys) { if (allSelected) n.delete(k); else n.add(k); } return n; }),
          isDisabled: (id) => all.some((r) => rowKey(r) === id && ((r.kind === 'piece' && r.p.consignment) || (r.kind === 'ds' && r.t.status === 'SHIPPED'))),
        }}
        mobileCard={{ primary: 'number', cells: ['item', 'variant', 'warehouse', 'rack', 'qty', 'value', 'status', 'why', 'actions'], layout: 'grid-2' }}
        toolbarExtra={(
          <>
            <Button variant="ghost" size="sm" disabled={!movable.length} onClick={() => { setBulkRack({}); setRackOpen(true); }}>
              Change rack{movable.length ? ` (${movable.length})` : ''}
            </Button>
            <Button variant="ghost" size="sm" disabled={!tickedDsRows.length || dsPrint.busy} onClick={() => void dsPrint.print(tickedDsRows)}>
              Print stickers{tickedDsRows.length ? ` (${tickedDsRows.length})` : ''}
            </Button>
          </>
        )}
      />

      {fill && <FillVariantDialog piece={fill} onClose={() => setFill(null)} />}

      {rackOpen && (
        <Modal title={`Change rack of ${movable.length} DS piece${movable.length === 1 ? '' : 's'}`} onClose={() => setRackOpen(false)} width="min(560px, 100%)">
          <p style={{ margin: 0, fontSize: 'var(--fs-13)', color: 'var(--fg-muted)' }}>Pick the new rack per warehouse. Each move is written to the rack ledger.</p>
          {rackGroups.map((wh) => {
            const ts = movable.filter((t) => t.warehouseId === wh);
            return (
              <div key={wh} style={{ display: 'grid', gap: 4 }}>
                <strong>{ts[0]?.warehouseCode ?? 'Warehouse'}: {ts.map((t) => t.dsNo).join(', ')}</strong>
                <LineRackSelect warehouseId={wh} value={bulkRack[wh] ?? null} onChange={(id) => setBulkRack((m) => ({ ...m, [wh]: id }))} ariaLabel={`New rack in ${ts[0]?.warehouseCode ?? 'warehouse'}`} />
              </div>
            );
          })}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
            <Button variant="ghost" size="md" onClick={() => setRackOpen(false)}>Cancel</Button>
            <Button variant="primary" size="md" disabled={movingRacks || !Object.values(bulkRack).some(Boolean)} onClick={() => void saveBulkRack()}>
              {movingRacks ? 'Moving...' : 'Save racks'}
            </Button>
          </div>
        </Modal>
      )}

      {assignOpen && (
        <Modal title="Auto assign DS number" onClose={() => setAssignOpen(null)} width="min(900px, 100%)">
          <p style={{ margin: 0, fontSize: 'var(--fs-13)', color: 'var(--fg-muted)' }}>
            Every piece gets its own DS number, in order, when you confirm. Saved as a stock transfer in the same warehouse, so the history and the old batch are kept.
          </p>
          <table className={styles.table}>
            <thead><tr><th>Item</th><th>Variant</th><th>Batch now</th><th>Warehouse</th><th style={{ textAlign: 'right' }}>Pieces</th><th>Rack</th></tr></thead>
            <tbody>
              {assignOpen.map((p) => (
                <tr key={p.key}>
                  <td style={{ fontFamily: 'var(--font-mono)' }}>{p.itemCode}</td>
                  <td title={variantKeyLabel(p.variantKey, '')}>{compactVariant(p.variantKey) || '-'}</td>
                  <td style={{ fontFamily: 'var(--font-mono)' }}>{pieceNumberLabel(p)}</td>
                  <td>{p.warehouseCode}</td>
                  <td style={{ textAlign: 'right' }}>{p.qty}</td>
                  <td><LineRackSelect warehouseId={p.warehouseId} value={racks[p.key] ?? null} onChange={(id) => setRacks((m) => ({ ...m, [p.key]: id }))} ariaLabel={`Rack for ${p.itemCode}`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
            <Button variant="ghost" size="md" onClick={() => setAssignOpen(null)}>Cancel</Button>
            <Button variant="primary" size="md" disabled={assigning} onClick={() => void confirmAssign()}>
              {assigning ? 'Assigning...' : 'Assign and print stickers'}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default DeadExtraStock;
