import { useCallback, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@2990s/design-system';
import { useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '../../../components/Layout';
import { DataTable } from '../../../components/DataTable';
import type { Column, DataTableChildRow } from '../../../components/dataTableTypes';
import { CenteredModal } from '../../../vendor/scm/components/Modal';
import { LineRackSelect } from '../../../vendor/scm/components/LineRackSelect';
import { useNotify } from '../../../vendor/scm/components/NotifyDialog';
import { setCodes, sofaSets, variantKeyLabel } from '../../../vendor/scm/lib/variant-key-label';
import { compactVariant } from '../../../vendor/scm/lib/ds-variant-rows';
import { primaryWhy, whyShort, whyTooltip } from '../../../vendor/scm/lib/dead-stock-why-label';
import { useCreateStockTransfer } from '../../../vendor/scm/lib/stock-queries';
import { authedFetch } from '../../../vendor/scm/lib/authed-fetch';
import { todayMyt } from '../../../vendor/scm/lib/dates';
import { useDeadPieces, useDsTags, useDsChangeRack, DS_KEY, fmtSen, fmtCount, pieceNumberLabel, conditionLabel, type DeadPiece, type DsTag, type DeadWhy } from '../../../vendor/scm/lib/dead-stock-queries';
import { writeLineExportFile, type LineExportMatrix } from '../../../components/dataTableLineExport';
import { useDsPrint } from '../../../vendor/scm/lib/ds-print';
import { mrpViews, rowBelongsToView } from '../mrp-views';
import { ConditionEdit, DsLink, RackCell, ValueCell, WhyCell } from './DsActions';
import { DeadStockRowActions, canFillVariant, type DeadRow, type RowTransfer } from './DeadStockRowActions';
import { FillVariantDialog } from './FillVariantDialog';
import { AutoAssignDsDialog, assignSetKey } from './AutoAssignDsDialog';
import { useApproveMrpTransfers, useMrpTransferSuggestions } from '../../../vendor/scm/lib/mrp-transfer-queries';
import { useWarehouses } from '../../../vendor/scm/lib/inventory-queries';
import styles from '../SalesOrderDetail.module.css';

/** A table row: one piece / DS piece, or a sofa set merged into one row like Procurement Overview's dead list (owner 2026-12-16). */
type Row = DeadRow | { kind: 'set'; key: string; label: string; itemCode: string; members: DeadRow[] };

const oneValue = (r: DeadRow): number => (r.kind === 'piece'
  ? (r.p.unitCostSen ?? 0) * r.p.qty
  : (r.t.unitCostSen ?? 0) * Math.max(0, r.t.freeQty));
const oneQty = (r: DeadRow): number => (r.kind === 'piece' ? r.p.qty : Math.max(0, r.t.freeQty));
const pieceOf = (r: DeadRow) => (r.kind === 'piece' ? r.p : r.t);
const leaves = (r: Row): DeadRow[] => (r.kind === 'set' ? r.members : [r]);
const first = (r: Row): DeadRow => leaves(r)[0]!;
const uniq = (xs: Array<string | null | undefined>): string => [...new Set(xs.filter((x): x is string => !!x))].join(', ');

const rowValue = (r: Row): number => leaves(r).reduce((n, m) => n + oneValue(m), 0);
const setCount = (ms: readonly DeadRow[]): number => {
  const per = new Map<string, number>();
  for (const m of ms) { const code = pieceOf(m).itemCode; per.set(code, (per.get(code) ?? 0) + oneQty(m)); }
  return Math.max(1, ...per.values());
};
/** PURE. How many sets a row is: the largest count of any one compartment (2A+2A+1A+1A = 2 sets). */
export const rowQty = (r: Row): number => (r.kind === 'set' ? setCount(leaves(r)) : oneQty(r));
const rowPcs = (r: Row): number => leaves(r).reduce((n, m) => n + oneQty(m), 0);
const rowCategory = (r: Row): string | null => pieceOf(first(r)).category;
const oneKey = (r: DeadRow): string => (r.kind === 'piece' ? `p:${r.p.key}` : `d:${r.t.dsNo}:${r.t.setSeq}`);
const rowKey = (r: Row): string => (r.kind === 'set' ? `s:${r.key}` : oneKey(r));
const rowItemCode = (r: Row): string => (r.kind === 'set' ? r.itemCode : pieceOf(r).itemCode);
const oneRack = (r: DeadRow): string | null => (r.kind === 'piece' ? r.p.racks.join(', ') || null : r.t.rackLabel && r.t.rackLabel !== '-' ? r.t.rackLabel : null);
const rowRack = (r: Row): string | null => uniq(leaves(r).map(oneRack)) || null;
const oneNumber = (r: DeadRow): string => (r.kind === 'piece' ? pieceNumberLabel(r.p) : r.t.dsNo);
const rowNumber = (r: Row): string => uniq(leaves(r).map(oneNumber));
const rowIdle = (r: Row): number | null => {
  const ds = leaves(r).flatMap((m) => (m.kind === 'piece' && m.p.idleDays != null ? [m.p.idleDays] : []));
  return ds.length ? Math.max(...ds) : null;
};

/** PURE. Sofa pieces sharing a batch (PO or DS number) and a model in one warehouse merge into one set row,
 *  grouped exactly as Procurement Overview's dead list does (StockHealthList.sofaSets). */
export function groupSofaSets(rows: readonly DeadRow[]): Row[] {
  const asSet = new Map(rows.map((r) => {
    const p = pieceOf(r);
    const batch = r.kind === 'piece' ? r.p.batchNo : r.t.dsNo;
    return [r, { warehouse: p.warehouseCode ?? '', category: (p.category ?? '').toUpperCase(), itemCode: p.itemCode, variantKey: p.variantKey, valueSen: oneValue(r), batches: batch ? [batch] : [] }] as const;
  }));
  const sets = sofaSets([...asSet.values()]);
  const groups = new Map<string, { label: string; members: DeadRow[] }>();
  const out: Row[] = [];
  for (const r of rows) {
    const s = sets.get(asSet.get(r)!);
    if (!s) { out.push(r); continue; }
    const g = groups.get(s.sortKey);
    if (g) { g.members.push(r); continue; }
    const fresh = { label: s.label, members: [r] };
    groups.set(s.sortKey, fresh);
    out.push({ kind: 'set', key: s.sortKey, label: s.label, itemCode: '', members: fresh.members });
  }
  return out.map((r) => {
    if (r.kind !== 'set') return r;
    if (r.members.length === 1) return r.members[0]!;
    return { ...r, itemCode: setCodes(r.members.map((m) => pieceOf(m).itemCode)) };
  });
}

/** PURE. Group the ticked unnumbered pieces by warehouse: one same-warehouse
 *  stock transfer per group gives them their DS numbers. */
export function assignGroups(pieces: readonly DeadPiece[], rackOf: (key: string) => string | null) {
  const by = new Map<string, DeadPiece[]>();
  for (const p of pieces) by.set(p.warehouseId, [...(by.get(p.warehouseId) ?? []), p]);
  const setOf = assignSetKey;
  return [...by].map(([warehouseId, ps]) => {
    const size = new Map<string, number>();
    for (const p of ps) { const g = setOf(p); if (g) size.set(g, (size.get(g) ?? 0) + 1); }
    return {
      warehouseId,
      items: ps.map((p) => {
        const g = setOf(p);
        return {
          itemCode: p.itemCode, productName: p.productName ?? undefined, variantKey: p.variantKey, qty: p.qty,
          batchNo: p.batchNo ?? undefined, rackId: rackOf(p.key), giveDs: true,
          ...(g && (size.get(g) ?? 0) > 1 ? { setGroup: g } : {}),
        };
      }),
    };
  });
}

/** PURE. The Change rack plan: one rack pick per warehouse, covering the ticked DS pieces on hand and
 *  the ticked pieces with no DS number yet, which get their DS number in the same save (owner 2026-12-16).
 *  A piece with no cost cannot be numbered, so it is counted apart. */
export function rackChangePlan(dsRows: readonly DsTag[], pieces: readonly DeadPiece[]) {
  const moveDs = dsRows.filter((t) => t.onHand > 0 && t.warehouseId);
  const giveDs = pieces.filter((p) => (p.unitCostSen ?? 0) > 0);
  const codeOf = new Map<string, string>();
  for (const t of moveDs) codeOf.set(t.warehouseId as string, t.warehouseCode ?? 'Warehouse');
  for (const p of giveDs) if (!codeOf.has(p.warehouseId)) codeOf.set(p.warehouseId, p.warehouseCode);
  const warehouses = [...codeOf].map(([warehouseId, warehouseCode]) => ({
    warehouseId, warehouseCode,
    dsNos: moveDs.filter((t) => t.warehouseId === warehouseId).map((t) => t.dsNo),
    pieces: giveDs.filter((p) => p.warehouseId === warehouseId),
  }));
  return { moveDs, giveDs, noCost: pieces.length - giveDs.length, warehouses, count: moveDs.length + giveDs.length };
}

/** PURE. The rows on screen as a spreadsheet, values in ringgit. */
export function exportMatrix(rows: readonly DeadRow[], whyOf: (r: DeadRow) => string): LineExportMatrix {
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

/** PURE. Category tabs to paint: every tab while the data is still loading (a 0 there is not known yet), then only tabs with pieces plus the open one. */
export function shownCatTabs<T extends { value: string; n: number }>(tabs: readonly T[], cat: string, loading: boolean): T[] {
  return tabs.filter((t) => loading || t.n > 0 || t.value === cat);
}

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
  const [assignSkipped, setAssignSkipped] = useState(0);
  const [racks, setRacks] = useState<Record<string, string | null>>({});
  const [assigning, setAssigning] = useState(false);
  const [rackOpen, setRackOpen] = useState(false);
  const [bulkRack, setBulkRack] = useState<Record<string, string | null>>({});
  const [movingRacks, setMovingRacks] = useState(false);
  const [fill, setFill] = useState<DeadPiece | null>(null);
  const [shown, setShown] = useState<Row[] | null>(null);
  const changeRack = useDsChangeRack();
  const qc = useQueryClient();

  const all: DeadRow[] = useMemo(() => [
    ...(piecesQ.data?.pieces ?? []).map((p): DeadRow => ({ kind: 'piece', p })),
    ...(tagsQ.data ?? []).filter((t) => t.freeQty > 0 && (t.status === 'FREE' || t.status === 'PARTLY_MATCHED')).map((t): DeadRow => ({ kind: 'ds', t })),
  ], [piecesQ.data, tagsQ.data]);

  const weekAgo = todayMyt(-7);
  const extraOf = useCallback((r: DeadRow): { why: DeadWhy[]; wanted: DeadPiece['wanted'] } => (r.kind === 'piece'
    ? { why: r.p.why, wanted: r.p.wanted }
    : piecesQ.data?.ds[r.t.dsNo] ?? { why: [], wanted: [] }), [piecesQ.data]);
  const isNew = (r: DeadRow) => r.kind === 'piece' && !!r.p.firstSeen && r.p.firstSeen >= weekAgo;
  const isWanted = useCallback((r: DeadRow) => extraOf(r).wanted.length > 0, [extraOf]);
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

  const matchQ = (r: DeadRow) => {
    if (!q) return true;
    const hay = r.kind === 'piece'
      ? [r.p.itemCode, r.p.productName, r.p.batchNo, r.p.warehouseCode, r.p.variantKey, ...r.p.racks, ...r.p.wanted.map((w) => w.soDocNo)]
      : [r.t.dsNo, r.t.itemCode, r.t.productName, r.t.sourceBatchNo, r.t.soDocNo, r.t.doNo, r.t.warehouseCode, r.t.rackLabel, r.t.variantKey];
    return hay.some((x) => (x ?? '').toLowerCase().includes(q));
  };
  const inCat = (r: DeadRow) => cat === 'all' || views.some((v) => v.value === cat && rowBelongsToView(v, rowCategory(r)));
  const searched = all.filter(matchQ);
  const catRows = searched.filter(inCat);
  const leafRows = catRows.filter((r) => (flag === 'new' ? isNew(r) : flag === 'wanted' ? isWanted(r) : true));
  const rows = groupSofaSets(leafRows);

  const pcs = (rs: readonly DeadRow[]) => rs.reduce((n, r) => n + oneQty(r), 0);
  const loading = piecesQ.isLoading || tagsQ.isLoading;
  const catTabs = [
    { value: 'all', label: 'All', n: pcs(searched) },
    ...shownCatTabs(views.map((v) => ({ value: v.value, label: v.label, n: pcs(searched.filter((r) => rowBelongsToView(v, rowCategory(r)))) })), cat, loading),
  ];
  const none = catRows.filter((r) => r.kind === 'piece');
  const free = catRows.filter((r) => r.kind === 'ds' && r.t.status === 'FREE');
  const kpis: Array<[string, string, string | null]> = [
    ['No DS number yet', `${fmtCount(pcs(none))} pcs`, `${fmtCount(none.length)} lines`],
    ['DS free', `${fmtCount(pcs(free))} pcs`, fmtSen(free.reduce((n, r) => n + oneValue(r), 0))],
    ['Wanted by an order', `${fmtCount(pcs(catRows.filter(isWanted)))} pcs`, fmtSen(catRows.filter(isWanted).reduce((n, r) => n + oneValue(r), 0))],
    ['Value on hand', fmtSen(catRows.reduce((n, r) => n + oneValue(r), 0)), `${fmtCount(pcs(catRows))} pcs`],
  ];
  const newRows = catRows.filter(isNew);
  const wantedRows = catRows.filter(isWanted);

  const tickedRows = rows.filter((r) => ticked.has(rowKey(r))).flatMap(leaves);
  const tickedPieceRows = tickedRows.flatMap((r) => (r.kind === 'piece' && !r.p.consignment ? [r.p] : []));
  const viewPieceRows = (shown ?? rows).flatMap(leaves).flatMap((r) => (r.kind === 'piece' && !r.p.consignment ? [r.p] : []));
  const assignScope = tickedPieceRows.length ? 'Ticked rows' : (catTabs.find((t) => t.value === cat)?.label ?? 'All');
  const tickedDsRows = tickedRows.flatMap((r) => (r.kind === 'ds' ? [r.t] : []));

  const openAssign = useCallback((ps: DeadPiece[]) => {
    const costed = ps.filter((p) => (p.unitCostSen ?? 0) > 0);
    if (!costed.length) { void notify({ title: ps.length ? 'These pieces have no cost. Set a value first.' : 'No piece without a DS number in this view.', tone: 'error' }); return; }
    setAssignSkipped(ps.length - costed.length);
    setRacks({});
    setAssignOpen(costed);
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
      void notify({ title: made.length ? 'Some DS numbers were not given' : 'DS numbers were not given', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' });
    } finally {
      setAssigning(false);
      if (made.length) {
        setAssignOpen(null);
        setTicked(new Set());
        await qc.invalidateQueries({ queryKey: DS_KEY });
      }
    }
  };

  const rackPlan = rackChangePlan(tickedDsRows, tickedPieceRows);
  const rackReady = rackPlan.warehouses.some((w) => bulkRack[w.warehouseId]);
  const saveBulkRack = async () => {
    setMovingRacks(true);
    const made: string[] = [];
    const errors: string[] = [];
    for (const g of assignGroups(rackPlan.giveDs.filter((p) => bulkRack[p.warehouseId]), (k) => bulkRack[rackPlan.giveDs.find((p) => p.key === k)?.warehouseId ?? ''] ?? null)) {
      try {
        // eslint-disable-next-line no-await-in-loop -- one transfer per warehouse, in order, each numbering its own pieces once
        const res = await createTransfer.mutateAsync({
          fromWarehouseId: g.warehouseId, toWarehouseId: g.warehouseId, transferDate: todayMyt(), needsDelivery: false,
          notes: 'DS numbers and rack from Dead & Extra Stock', items: g.items,
        });
        made.push(res.id);
      } catch (e) {
        errors.push(`DS numbers in ${rackPlan.warehouses.find((w) => w.warehouseId === g.warehouseId)?.warehouseCode ?? 'a warehouse'}: ${e instanceof Error ? e.message : 'not given'}`);
      }
    }
    const failedDs: string[] = [];
    for (const t of rackPlan.moveDs) {
      const to = bulkRack[t.warehouseId as string] ?? null;
      if (!to || to === t.rackId) continue;
      try {
        // eslint-disable-next-line no-await-in-loop -- one rack move per piece, in order, each written to the rack ledger
        await changeRack.mutateAsync({ dsNo: t.dsNo, seq: t.setSeq, rackId: to });
      } catch {
        failedDs.push(t.dsNo);
      }
    }
    if (failedDs.length) errors.push(`Rack not changed: ${failedDs.join(', ')}`);
    await qc.invalidateQueries({ queryKey: DS_KEY });
    setMovingRacks(false);
    setTicked(new Set());
    setRackOpen(false);
    if (made.length) {
      const tags = (await Promise.all(made.map((id) => authedFetch<{ tags: DsTag[] }>(`/dead-stock/tags?doc=${encodeURIComponent(id)}`).then((r) => r.tags)))).flat();
      void dsPrint.print(tags);
    }
    if (errors.length) void notify({ title: 'Some lines were not saved', body: `${errors.join('\n')}\nEverything else was saved. Tick the rest again and retry.`, tone: 'error' });
  };
  const whyText = (r: DeadRow) => whyTooltip(extraOf(r).why).replace(/\n/g, '; ');
  const exportView = () => void writeLineExportFile(exportMatrix((shown ?? rows).flatMap(leaves), whyText), 'Dead stock', `dead-extra-stock-${todayMyt()}.xlsx`,
    [`Dead & Extra Stock, ${todayMyt()}`, `Category ${cat}${flag ? `, ${flag}` : ''}${q ? `, search "${q}"` : ''}`]);

  const whyOf = (r: Row) => extraOf(first(r)).why;
  const wantedOf = (r: Row) => leaves(r).flatMap((m) => (isWanted(m) ? extraOf(m).wanted : []));
  const numberCell = (m: DeadRow) => (m.kind === 'piece'
    ? <span className={`${oneLine} font-mono text-[12px]`} title={m.p.consignment ? 'Consignment stock' : undefined}>{pieceNumberLabel(m.p)}{m.p.consignment ? ' (C)' : ''}</span>
    : (
      <span className="block leading-tight">
        <span className={`${oneLine} text-[12px]`}><DsLink dsNo={m.t.dsNo} /></span>
        {m.t.sourceBatchNo && <span className={muted} title={`was ${m.t.sourceBatchNo}`}>was {m.t.sourceBatchNo}</span>}
        {m.t.bulk && m.t.matchedQty > 0 && <span className={muted}>{m.t.matchedQty} of {m.t.matchedQty + m.t.freeQty} matched</span>}
      </span>
    ));
  const itemCell = (code: string, variantKey: string, name: string | null, chipFor: DeadPiece | null) => {
    const full = variantKeyLabel(variantKey, '');
    return (
      <span className="block leading-tight" title={[code, name, full].filter(Boolean).join('\n')}>
        <span className="flex items-center gap-1">
          <span className="truncate">{code}</span>
          {chipFor && (
            <button type="button" onClick={(e) => { e.stopPropagation(); setFill(chipFor); }} title="No variant keyed on this stock, so no order can take it. Click to fill the variant."
              className="shrink-0 rounded border border-amber-500/40 bg-warning-bg px-1 text-[10px] font-semibold text-warning-text hover:brightness-95">
              No variant
            </button>
          )}
        </span>
        {full && (
          <>
            <span className="block max-w-[320px] truncate text-[10.5px] text-ink-muted [.whitespace-normal_&]:hidden">{full}</span>
            <span className="hidden text-[10.5px] text-ink-muted [.whitespace-normal_&]:block">{full}</span>
          </>
        )}
      </span>
    );
  };
  const soCell = (r: Row) => {
    const held = leaves(r).flatMap((m) => (m.kind === 'ds' && m.t.soDocNo ? [`${m.t.soDocNo}${m.t.matchedBy === 'hand' ? ' (hand)' : ''}`] : []));
    if (held.length) return <span className={`${oneLine} font-mono text-[12px]`}>{[...new Set(held)].join(', ')}</span>;
    const w = wantedOf(r);
    if (!w.length) return <span className="text-ink-muted">-</span>;
    const f = first(r);
    const elsewhere = f.kind === 'piece' && w[0]!.warehouseId && w[0]!.warehouseId !== f.p.warehouseId;
    return (
      <span className="block leading-tight" title={w.map((x) => x.soDocNo).join(', ')}>
        <span className={`${oneLine} text-[11px] font-bold text-orange-700`}>WANTED</span>
        <span className={`${oneLine} font-mono text-[11px]`}>{w[0]!.soDocNo}{w.length > 1 ? ` +${w.length - 1}` : ''}{elsewhere ? ` (${whCode(w[0]!.warehouseId) ?? 'other wh'})` : ''}</span>
        {f.kind === 'piece' && f.p.dsFirst && !elsewhere && <span className={`${oneLine} text-[10.5px] text-ink-muted`}>Give a DS number first</span>}
      </span>
    );
  };
  const actionsCell = (m: DeadRow, mates: readonly DeadRow[]) => (
    <DeadStockRowActions row={m} wanted={isWanted(m)} transfer={m.kind === 'piece' ? transferFor(m.p) : null}
      onGiveDs={(p) => openAssign(mates.length > 1 ? mates.flatMap((x) => (x.kind === 'piece' && !x.p.consignment ? [x.p] : [])) : [p])} onFill={setFill}
      setTags={mates.flatMap((x) => (x.kind === 'ds' ? [x.t] : []))} />
  );
  const columns: Column<Row>[] = [
    {
      key: 'item', label: 'Item / variant', width: '144px',
      getValue: rowItemCode,
      searchValue: (r) => leaves(r).map((m) => `${pieceOf(m).itemCode} ${pieceOf(m).productName ?? ''} ${variantKeyLabel(pieceOf(m).variantKey, '')}`).join(' '),
      exportValue: (r) => rowItemCode(r),
      render: (r) => {
        const f = first(r);
        const p = pieceOf(f);
        const chip = r.kind !== 'set' && f.kind === 'piece' && canFillVariant(f.p) ? f.p : null;
        return itemCell(rowItemCode(r), p.variantKey, r.kind === 'set' ? r.members.map((m) => pieceOf(m).productName ?? pieceOf(m).itemCode).join(' + ') : p.productName, chip);
      },
    },
    {
      key: 'warehouse', label: 'Warehouse', width: '70px',
      getValue: (r) => pieceOf(first(r)).warehouseCode ?? '-',
      render: (r) => <span className={oneLine}>{pieceOf(first(r)).warehouseCode ?? '-'}</span>,
    },
    {
      key: 'category', label: 'Category', width: '86px', defaultHidden: true,
      getValue: (r) => rowCategory(r) ?? '-',
      render: (r) => <span className={oneLine}>{rowCategory(r) ?? '-'}</span>,
    },
    {
      key: 'set', label: 'Sofa set', width: '72px',
      getValue: (r) => (r.kind === 'set' ? r.label : '-'),
      render: (r) => (r.kind === 'set' ? <span className={oneLine} title={r.label}>{r.label}</span> : <span className="text-ink-muted">-</span>),
    },
    {
      key: 'qty', label: 'Dead qty', width: '80px', align: 'right', filterType: 'number',
      getValue: rowPcs, numberValue: rowPcs, exportValue: rowPcs,
      render: (r) => (r.kind === 'set'
        ? <span className="block whitespace-nowrap leading-tight">{rowQty(r)} {rowQty(r) === 1 ? 'set' : 'sets'}<span className="block text-[10.5px] text-ink-muted">{rowPcs(r)} pcs</span></span>
        : rowQty(r)),
      total: (rs) => `${fmtCount(rs.reduce((n, r) => n + rowPcs(r), 0))} pcs`,
    },
    {
      key: 'value', label: 'Value', width: '104px', align: 'right', filterType: 'number', exportFormat: 'money',
      getValue: rowValue, numberValue: (r) => rowValue(r) / 100, exportValue: (r) => rowValue(r) / 100,
      render: (r) => { const l = leaves(r); const one = l.length === 1 && l[0]!.kind === 'ds' ? l[0]!.t : null; return one ? <ValueCell tag={one} text={fmtSen(rowValue(r))} /> : <span className="whitespace-nowrap">{fmtSen(rowValue(r))}</span>; },
      total: (rs) => fmtSen(rs.reduce((n, r) => n + rowValue(r), 0)),
    },
    {
      key: 'idle', label: 'Days since it last went out', width: '64px', align: 'right', filterType: 'number',
      getValue: rowIdle, numberValue: rowIdle,
      render: (r) => { const d = rowIdle(r); return <span className={(d ?? 0) > 365 ? 'text-err' : ''}>{d ?? '-'}</span>; },
    },
    {
      key: 'number', label: 'Number', width: '112px',
      getValue: rowNumber,
      render: (r) => (r.kind === 'set' && new Set(r.members.map(oneNumber)).size > 1 ? <span className={`${oneLine} font-mono text-[12px]`} title={rowNumber(r)}>{rowNumber(r)}</span> : numberCell(first(r))),
    },
    {
      key: 'rack', label: 'Rack', width: '72px',
      getValue: (r) => rowRack(r) ?? 'No rack',
      render: (r) => { const l = leaves(r); if (l.length === 1 && l[0]!.kind === 'ds') return <RackCell tag={l[0]!.t} />; return rowRack(r) ? <span className={`${oneLine} font-semibold`} title={rowRack(r) ?? undefined}>{rowRack(r)}</span> : <span className="text-ink-muted">No rack</span>; },
    },
    {
      key: 'condition', label: 'Condition', width: '72px',
      getValue: (r) => { const f = first(r); return f.kind === 'ds' ? conditionLabel(f.t.condition) : '-'; },
      render: (r) => { const ts = leaves(r).flatMap((m) => (m.kind === 'ds' ? [m.t] : [])); return ts.length ? <ConditionEdit tags={ts} /> : <span className="text-ink-muted">-</span>; },
    },
    {
      key: 'ds_status', label: 'Numbered', width: '96px', defaultHidden: true,
      getValue: (r) => (first(r).kind === 'ds' ? 'Numbered' : 'Not numbered'),
      render: (r) => (first(r).kind === 'ds' ? 'Numbered' : 'Not numbered'),
    },
    {
      key: 'reason', label: 'Why dead', width: '80px',
      getValue: (r) => { const p = primaryWhy(whyOf(r)).primary; return p ? whyShort(p.cause) : '-'; },
      exportValue: (r) => whyText(first(r)),
      render: (r) => <WhyCell why={whyOf(r)} />,
    },
    {
      key: 'so', label: 'Sales order', width: '118px', defaultHidden: true,
      getValue: (r) => wantedOf(r)[0]?.soDocNo ?? '-',
      render: soCell,
    },
    {
      key: 'actions', label: '', width: '198px', align: 'right', disableSort: true, disableFilter: true, canHide: false,
      exportValue: () => null,
      render: (r) => actionsCell(first(r), leaves(r)),
    },
  ];
  const childRows = (r: Row): DataTableChildRow[] => (r.kind !== 'set' ? [] : r.members.map((m) => {
    const p = pieceOf(m);
    return {
      key: oneKey(m),
      cells: {
        item: itemCell(p.itemCode, p.variantKey, p.productName, m.kind === 'piece' && canFillVariant(m.p) ? m.p : null),
        warehouse: p.warehouseCode ?? '-',
        qty: oneQty(m),
        value: m.kind === 'ds' ? <ValueCell tag={m.t} text={fmtSen(oneValue(m))} /> : <span className="whitespace-nowrap">{fmtSen(oneValue(m))}</span>,
        idle: m.kind === 'piece' ? m.p.idleDays ?? '-' : '-',
        number: numberCell(m),
        rack: m.kind === 'ds' ? <RackCell tag={m.t} /> : oneRack(m) ?? <span className="text-ink-muted">No rack</span>,
        condition: m.kind === 'ds' ? <ConditionEdit tags={[m.t]} /> : '-',
        reason: <WhyCell why={extraOf(m).why} />,
        actions: actionsCell(m, [m]),
      },
    };
  }));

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
            <Button variant="primary" size="md" onClick={() => openAssign(tickedPieceRows.length ? tickedPieceRows : viewPieceRows)}>
              Auto assign DS number{tickedPieceRows.length ? ` (${fmtCount(tickedPieceRows.reduce((n, p) => n + p.qty, 0))} pcs ticked)` : ''}
            </Button>
          </div>
        )}
      />

      <div className="no-scrollbar -mx-4 flex items-center gap-1 overflow-x-auto border-b border-border px-4 sm:mx-0 sm:px-0 [&>*]:shrink-0" role="tablist" aria-label="Category">
        {catTabs.map((t) => (
          <button key={t.value} type="button" role="tab" aria-selected={cat === t.value} className={tabCls(cat === t.value)} onClick={() => setParam('cat', t.value)}>
            {t.label}
            <span className={`rounded-full px-1.5 text-[10.5px] font-semibold ${cat === t.value ? 'bg-primary-soft text-primary' : 'bg-bg text-ink-muted'}`}>{loading ? '...' : fmtCount(t.n)}</span>
          </button>
        ))}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 'var(--space-3)' }}>
        {kpis.map(([k, v, sub]) => (
          <div key={k} className={styles.card} style={{ padding: 'var(--space-3)', minWidth: 0 }}>
            <div style={{ fontSize: 'var(--fs-11)', letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--fg-muted)' }}>{k}</div>
            <div style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.3, overflowWrap: 'anywhere' }}>{loading ? 'Loading...' : v}</div>
            {sub && !loading && <div style={{ fontSize: 'var(--fs-12, 12px)', color: 'var(--fg-muted)' }}>{sub}</div>}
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

      {/^[A-Z]{1,4}-DS\d+$/i.test(qRaw.trim()) && !rows.some((r) => leaves(r).some((m) => m.kind === 'ds' && m.t.dsNo.toLowerCase() === qRaw.trim().toLowerCase())) && (
        <p className="text-[12px] text-ink-secondary">
          {qRaw.trim().toUpperCase()} is not dead stock now (allocated, shipped or not in this company). <Link className="text-primary underline" to={`/scm/ds/${encodeURIComponent(qRaw.trim().toUpperCase())}`}>Open {qRaw.trim().toUpperCase()}</Link>
        </p>
      )}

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
        search={{ value: qRaw, onChange: (v) => setParam('q', v), placeholder: 'Search item, DS number, batch, SO, rack', scope: 'server', totalRecords: rows.length }}
        onFilteredRowsChange={setShown}
        onExport={exportView}
        exportName="dead-extra-stock"
        selection={{
          selectedIds: ticked,
          onToggle: (id) => setTicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; }),
          onToggleAll: (keys, allSelected) => setTicked((s) => { const n = new Set(s); for (const k of keys) { if (allSelected) n.delete(k); else n.add(k); } return n; }),
          isDisabled: (id) => all.some((r) => rowKey(r) === id && ((r.kind === 'piece' && r.p.consignment) || (r.kind === 'ds' && r.t.status === 'SHIPPED'))),
        }}
        mobileCard={{ primary: 'item', cells: ['number', 'warehouse', 'rack', 'qty', 'value', 'condition', 'reason', 'set', 'actions'], layout: 'grid-2' }}
        expandable={{ childRows, rowKey: (r) => (r.kind === 'set' ? rowKey(r) : '') }}
        toolbarExtra={(
          <>
            <Button variant="ghost" size="sm" disabled={!rackPlan.count} onClick={() => { setBulkRack({}); setRackOpen(true); }}>
              Change rack{rackPlan.count ? ` (${rackPlan.count})` : ''}
            </Button>
            <Button variant="ghost" size="sm" disabled={!tickedDsRows.length || dsPrint.busy} onClick={() => void dsPrint.print(tickedDsRows)}>
              Print stickers{tickedDsRows.length ? ` (${tickedDsRows.length})` : ''}
            </Button>
          </>
        )}
      />

      {fill && <FillVariantDialog piece={fill} onClose={() => setFill(null)} />}

      {rackOpen && (
        <CenteredModal title={`Change rack of ${rackPlan.count} line${rackPlan.count === 1 ? '' : 's'}`} onClose={() => setRackOpen(false)} width="min(560px, 100%)">
          <p style={{ margin: 0, fontSize: 'var(--fs-13)', color: 'var(--fg-muted)' }}>
            Pick the new rack per warehouse. A warehouse with no rack picked is left as it is. Each move is written to the rack ledger.
            {rackPlan.giveDs.length > 0 && ` ${rackPlan.giveDs.length} line${rackPlan.giveDs.length === 1 ? ' has' : 's have'} no DS number yet: saving gives ${rackPlan.giveDs.length === 1 ? 'it one' : 'them one'} and prints the stickers.`}
          </p>
          {rackPlan.noCost > 0 && (
            <p style={{ margin: 0, fontSize: 'var(--fs-13)', color: 'var(--warning-text)', fontWeight: 600 }}>
              {rackPlan.noCost} ticked line{rackPlan.noCost === 1 ? ' has' : 's have'} no cost and {rackPlan.noCost === 1 ? 'is' : 'are'} left out. Set a value first.
            </p>
          )}
          {rackPlan.warehouses.map((w) => (
            <div key={w.warehouseId} style={{ display: 'grid', gap: 4 }}>
              <strong>{w.warehouseCode}: {[...w.dsNos, ...w.pieces.map((p) => `${p.itemCode} (new DS)`)].join(', ')}</strong>
              <LineRackSelect warehouseId={w.warehouseId} value={bulkRack[w.warehouseId] ?? null} onChange={(id) => setBulkRack((m) => ({ ...m, [w.warehouseId]: id }))} ariaLabel={`New rack in ${w.warehouseCode}`} />
              {!bulkRack[w.warehouseId] && <span style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }}>Not saved: no rack picked{w.pieces.length ? ', so no DS number either' : ''}.</span>}
            </div>
          ))}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
            <Button variant="ghost" size="md" onClick={() => setRackOpen(false)}>Cancel</Button>
            <Button variant="primary" size="md" disabled={movingRacks || !rackReady} onClick={() => void saveBulkRack()}>
              {movingRacks ? 'Saving...' : 'Save racks'}
            </Button>
          </div>
        </CenteredModal>
      )}

      {assignOpen && (
        <AutoAssignDsDialog pieces={assignOpen} skippedNoCost={assignSkipped} scopeLabel={assignScope} racks={racks}
          onRack={(k, id) => setRacks((m) => ({ ...m, [k]: id }))}
          assigning={assigning} onConfirm={() => void confirmAssign()} onClose={() => setAssignOpen(null)} />
      )}
    </div>
  );
}

export default DeadExtraStock;
