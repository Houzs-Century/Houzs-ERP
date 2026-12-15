import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@2990s/design-system';
import { PageHeader } from '../../../components/Layout';
import { Modal } from '../../../vendor/scm/components/Modal';
import { LineRackSelect } from '../../../vendor/scm/components/LineRackSelect';
import { useNotify } from '../../../vendor/scm/components/NotifyDialog';
import { variantKeyLabel } from '../../../vendor/scm/lib/variant-key-label';
import { useCreateStockTransfer } from '../../../vendor/scm/lib/stock-queries';
import { authedFetch } from '../../../vendor/scm/lib/authed-fetch';
import { todayMyt } from '../../../vendor/scm/lib/dates';
import { useDeadPieces, useDsTags, useDsChangeRack, fmtSen, fmtCount, pieceNumberLabel, conditionLabel, DS_CONDITIONS, type DeadPiece, type DsCondition, type DsTag } from '../../../vendor/scm/lib/dead-stock-queries';
import { writeLineExportFile, type LineExportMatrix } from '../../../components/dataTableLineExport';
import { useDsPrint } from '../../../vendor/scm/lib/ds-print';
import { mrpViews, rowBelongsToView } from '../mrp-views';
import { AllocateButton, ChangeRackButton, ConditionSelect, DsLink, EditValueButton, ReturnToSupplierButton, WhyCell, WriteOffButton } from './DsActions';
import { useApproveMrpTransfers, useMrpTransferSuggestions, type SkuTransferSuggestion } from '../../../vendor/scm/lib/mrp-transfer-queries';
import { useWarehouses } from '../../../vendor/scm/lib/inventory-queries';
import styles from '../SalesOrderDetail.module.css';

type StatusTab = 'ALL' | 'NONE' | 'FREE' | 'MATCHED' | 'SHIPPED';
type Row = { kind: 'piece'; p: DeadPiece } | { kind: 'ds'; t: DsTag };

const STATUS_TABS: Array<[StatusTab, string]> = [['ALL', 'All'], ['NONE', 'No number'], ['FREE', 'Free'], ['MATCHED', 'Matched'], ['SHIPPED', 'Shipped']];

const rowValue = (r: Row): number => (r.kind === 'piece'
  ? (r.p.unitCostSen ?? 0) * r.p.qty
  : r.t.status === 'SHIPPED' ? 0 : (r.t.unitCostSen ?? 0) * Math.max(0, r.t.onHand));
const rowCategory = (r: Row): string | null => (r.kind === 'piece' ? r.p.category : r.t.category);
const rowStatus = (r: Row): StatusTab => (r.kind === 'piece' ? 'NONE' : r.t.status === 'VOID' ? 'ALL' : r.t.status);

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
export function exportMatrix(rows: ReadonlyArray<{ kind: 'piece'; p: DeadPiece } | { kind: 'ds'; t: DsTag }>, whyOf: (r: { kind: 'piece'; p: DeadPiece } | { kind: 'ds'; t: DsTag }) => string): LineExportMatrix {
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

/** Dead & Extra Stock (owner 2026-12-15): every dead piece, numbered or not, in one table. */
export function DeadExtraStock() {
  const navigate = useNavigate();
  const notify = useNotify();
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') as StatusTab | null) ?? 'ALL';
  const flag = params.get('flag');
  const cond = (params.get('cond') as DsCondition | null) ?? null;
  const cat = params.get('cat') ?? 'all';
  const q = (params.get('q') ?? '').trim().toLowerCase();
  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v == null || v === '' || v === 'all' || v === 'ALL') next.delete(k); else next.set(k, v);
    setParams(next, { replace: true });
  };

  const piecesQ = useDeadPieces();
  const tagsQ = useDsTags(null);
  const views = useMemo(() => mrpViews(), []);
  const dsPrint = useDsPrint();
  const createTransfer = useCreateStockTransfer();

  const [tickedPieces, setTickedPieces] = useState<Set<string>>(new Set());
  const [tickedDs, setTickedDs] = useState<Set<string>>(new Set());
  const [assignOpen, setAssignOpen] = useState<DeadPiece[] | null>(null);
  const [racks, setRacks] = useState<Record<string, string | null>>({});
  const [assigning, setAssigning] = useState(false);
  const [rackOpen, setRackOpen] = useState(false);
  const [bulkRack, setBulkRack] = useState<Record<string, string | null>>({});
  const [movingRacks, setMovingRacks] = useState(false);
  const changeRack = useDsChangeRack();

  const all: Row[] = useMemo(() => [
    ...(piecesQ.data?.pieces ?? []).map((p): Row => ({ kind: 'piece', p })),
    ...(tagsQ.data ?? []).filter((t) => t.status !== 'VOID').map((t): Row => ({ kind: 'ds', t })),
  ], [piecesQ.data, tagsQ.data]);

  const weekAgo = todayMyt(-7);
  const extraOf = (r: Row) => (r.kind === 'piece' ? { why: r.p.why, wanted: r.p.wanted } : piecesQ.data?.ds[r.t.dsNo] ?? { why: [], wanted: [] });
  const isNew = (r: Row) => r.kind === 'piece' && !!r.p.firstSeen && r.p.firstSeen >= weekAgo;
  const isWanted = (r: Row) => (r.kind === 'piece' || r.t.status === 'FREE') && extraOf(r).wanted.length > 0;
  const transfersQ = useMrpTransferSuggestions(false);
  const approve = useApproveMrpTransfers();
  const whs = useWarehouses();
  const whCode = (id: string | null) => (id ? whs.data?.find((w) => w.id === id)?.code ?? null : null);
  const transferFor = (p: DeadPiece): { s: SkuTransferSuggestion; qty: number } | null => {
    if (!transfersQ.data?.enabled) return null;
    for (const sug of transfersQ.data.skus) {
      if (sug.itemCode !== p.itemCode || sug.variantKey !== p.variantKey) continue;
      const src = sug.sources.find((x) => x.warehouseId === p.warehouseId && x.suggestedQty > 0);
      if (src) return { s: sug, qty: Math.min(src.suggestedQty, p.qty) };
    }
    return null;
  };
  const inCat = (r: Row) => cat === 'all' || views.some((v) => v.value === cat && rowBelongsToView(v, rowCategory(r)));
  const matchQ = (r: Row) => {
    if (!q) return true;
    const hay = r.kind === 'piece'
      ? [r.p.itemCode, r.p.productName, r.p.batchNo, r.p.warehouseCode, ...r.p.racks]
      : [r.t.dsNo, r.t.itemCode, r.t.productName, r.t.sourceBatchNo, r.t.soDocNo, r.t.doNo, r.t.warehouseCode, r.t.rackLabel];
    return hay.some((x) => (x ?? '').toLowerCase().includes(q));
  };
  const inCond = (r: Row) => !cond || (r.kind === 'ds' && r.t.condition === cond);
  const catRows = all.filter(inCat).filter(matchQ).filter(inCond).filter((r) => (flag === 'new' ? isNew(r) : flag === 'wanted' ? isWanted(r) : true));
  const rows = catRows.filter((r) => status === 'ALL' || rowStatus(r) === status);

  const count = (s: StatusTab) => catRows.filter((r) => s === 'ALL' || rowStatus(r) === s).length;
  const kpi = {
    none: catRows.reduce((n, r) => n + (r.kind === 'piece' ? r.p.qty : 0), 0),
    noneLines: catRows.filter((r) => r.kind === 'piece').length,
    free: catRows.filter((r) => r.kind === 'ds' && r.t.status === 'FREE').length,
    matched: catRows.filter((r) => r.kind === 'ds' && r.t.status === 'MATCHED').length,
    value: catRows.reduce((n, r) => n + rowValue(r), 0),
  };
  const allInCat = all.filter(inCat).filter(matchQ);
  const newRows = allInCat.filter(isNew);
  const wantedRows = allInCat.filter(isWanted);
  const catTotals = views.map((v) => {
    const rs = all.filter((r) => rowBelongsToView(v, rowCategory(r))).filter(matchQ);
    return { v, n: rs.length, value: rs.reduce((a, r) => a + rowValue(r), 0) };
  });
  const allTotal = { n: all.filter(matchQ).length, value: all.filter(matchQ).reduce((a, r) => a + rowValue(r), 0) };

  const pieceByKey = new Map((piecesQ.data?.pieces ?? []).map((p) => [p.key, p]));
  const tickedPieceRows = [...tickedPieces].map((k) => pieceByKey.get(k)).filter((p): p is DeadPiece => !!p && !p.consignment);
  const tickedDsRows = (tagsQ.data ?? []).filter((t) => tickedDs.has(t.dsNo));

  const toggle = (set: Set<string>, k: string, setter: (s: Set<string>) => void) => {
    const n = new Set(set);
    if (n.has(k)) n.delete(k); else n.add(k);
    setter(n);
  };

  const openAssign = (ps: DeadPiece[]) => {
    if (!ps.length) { void notify({ title: 'Tick at least one piece with no DS number first.', tone: 'error' }); return; }
    setRacks({});
    setAssignOpen(ps);
  };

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
      setTickedPieces(new Set());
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
  const whyText = (r: Row) => extraOf(r).why.map((w) => [w.cause, ...w.docs.map((d) => d.no)].join(' ')).join('; ');
  const exportView = () => void writeLineExportFile(exportMatrix(rows, whyText), 'Dead stock', `dead-extra-stock-${todayMyt()}.xlsx`,
    [`Dead & Extra Stock, ${todayMyt()}`, `Category ${cat}, status ${status}${cond ? `, condition ${conditionLabel(cond)}` : ''}${flag ? `, ${flag}` : ''}${q ? `, search "${q}"` : ''}`]);

  const WantedBadge = ({ r }: { r: Row }) => {
    if (!isWanted(r)) return null;
    const w = extraOf(r).wanted[0]!;
    const elsewhere = r.kind === 'piece' && w.warehouseId && w.warehouseId !== r.p.warehouseId;
    return (
      <div style={{ marginTop: 2, fontSize: 'var(--fs-11)', fontWeight: 700, color: 'var(--c-orange, #c2410c)' }}>
        WANTED by {w.soDocNo}{extraOf(r).wanted.length > 1 ? ` +${extraOf(r).wanted.length - 1}` : ''}
        {elsewhere ? ` (sells from ${whCode(w.warehouseId) ?? 'another warehouse'})` : ''}
      </div>
    );
  };

  const tab = (active: boolean): React.CSSProperties => ({
    padding: '5px 11px', borderRadius: 'var(--radius-md)', border: '1px solid var(--line)', cursor: 'pointer',
    background: active ? 'var(--c-ink)' : 'var(--c-paper)', color: active ? 'var(--c-paper)' : 'var(--c-ink)', fontSize: 'var(--fs-13)',
  });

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
      <p style={{ margin: 0, fontSize: 'var(--fs-13)', color: 'var(--fg-muted)' }}>
        Pieces no open order needs, numbered or not. A piece with no DS number keeps working as today, matched by its PO / PCO batch and rack.
      </p>

      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }} role="tablist" aria-label="Category">
        <button type="button" style={tab(cat === 'all')} onClick={() => setParam('cat', null)}>All · {fmtCount(allTotal.n)} lines · {fmtSen(allTotal.value)}</button>
        {catTotals.map(({ v, n, value }) => (
          <button key={v.value} type="button" style={tab(cat === v.value)} onClick={() => setParam('cat', v.value)}>
            {v.label} · {fmtCount(n)} lines · {fmtSen(value)}
          </button>
        ))}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 'var(--space-3)' }}>
        {([['No DS number yet', `${fmtCount(kpi.noneLines)} lines · ${fmtCount(kpi.none)} pcs`], ['DS free', String(kpi.free)], ['DS matched to SO', String(kpi.matched)], ['Value on hand', fmtSen(kpi.value)]] as const).map(([k, v]) => (
          <div key={k} className={styles.card} style={{ padding: 'var(--space-3)' }}>
            <div style={{ fontSize: 'var(--fs-11)', letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--fg-muted)' }}>{k}</div>
            <div style={{ fontSize: 'var(--fs-20, 20px)', fontWeight: 700 }}>{v}</div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        <button type="button" style={tab(flag === 'new')} onClick={() => setParam('flag', flag === 'new' ? null : 'new')}>
          New this week · {fmtCount(newRows.length)} lines · {fmtSen(newRows.reduce((n, r) => n + rowValue(r), 0))}
        </button>
        <button type="button" style={tab(flag === 'wanted')} onClick={() => setParam('flag', flag === 'wanted' ? null : 'wanted')}>
          Now wanted by an order · {wantedRows.length}
        </button>
        <span style={{ width: 'var(--space-3)' }} />
        <button type="button" style={tab(!cond)} onClick={() => setParam('cond', null)}>Any condition</button>
        {DS_CONDITIONS.map((k) => (
          <button key={k} type="button" style={tab(cond === k)} onClick={() => setParam('cond', k)}>
            {conditionLabel(k)} · {all.filter((r) => r.kind === 'ds' && r.t.condition === k).length}
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
        {STATUS_TABS.map(([k, label]) => (
          <button key={k} type="button" style={tab(status === k)} onClick={() => setParam('status', k)}>{label} · {count(k)}</button>
        ))}
        <input type="search" placeholder="DS number, batch, item, SO" defaultValue={params.get('q') ?? ''}
          onChange={(e) => setParam('q', e.target.value)} className={styles.fieldInput} style={{ maxWidth: 260 }} aria-label="Search" />
        <span style={{ marginLeft: 'auto' }} />
        <Button variant="ghost" size="md" disabled={!movable.length} onClick={() => { setBulkRack({}); setRackOpen(true); }}>
          Change rack (ticked{movable.length ? ` ${movable.length}` : ''})
        </Button>
        <Button variant="ghost" size="md" disabled={!tickedDsRows.length || dsPrint.busy} onClick={() => void dsPrint.print(tickedDsRows)}>
          Print stickers (ticked{tickedDsRows.length ? ` ${tickedDsRows.length}` : ''})
        </Button>
        <Button variant="ghost" size="md" disabled={!rows.length} onClick={exportView}>Export to Excel</Button>
      </div>

      <section className={styles.card}>
        <div className={styles.cardBody} style={{ overflowX: 'auto' }}>
          {piecesQ.isLoading || tagsQ.isLoading ? <p>Loading...</p> : (
            <table className={styles.table} aria-label="Dead and extra stock">
              <thead>
                <tr>
                  <th />
                  <th>Number</th><th>Item</th><th>Variant</th><th>Warehouse</th><th>Rack</th>
                  <th style={{ textAlign: 'right' }}>Qty</th><th style={{ textAlign: 'right' }}>Value</th>
                  <th>Status</th><th>Why dead</th><th>Sales order</th><th>Delivery order</th><th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={13} className={styles.muted}>Nothing here.</td></tr>}
                {rows.map((r) => (r.kind === 'piece' ? (
                  <tr key={r.p.key}>
                    <td>
                      <input type="checkbox" disabled={r.p.consignment} checked={tickedPieces.has(r.p.key)}
                        onChange={() => toggle(tickedPieces, r.p.key, setTickedPieces)} aria-label={`Tick ${r.p.itemCode} ${r.p.batchNo ?? ''}`}
                        title={r.p.consignment ? 'Consignment stock stays the supplier\'s and cannot get a DS number' : undefined} />
                    </td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{pieceNumberLabel(r.p)}</td>
                    <td><span style={{ fontFamily: 'var(--font-mono)' }}>{r.p.itemCode}</span><div className={styles.muted}>{r.p.productName}</div></td>
                    <td>{variantKeyLabel(r.p.variantKey, '(no variant)')}</td>
                    <td>{r.p.warehouseCode}</td>
                    <td>{r.p.racks.join(', ') || '-'}</td>
                    <td style={{ textAlign: 'right' }}>{r.p.qty}</td>
                    <td style={{ textAlign: 'right' }}>{fmtSen(rowValue(r))}</td>
                    <td>NO NUMBER{r.p.idleDays != null && <div className={styles.muted}>{r.p.idleDays} days idle</div>}{r.p.consignment && <div className={styles.muted}>Consignment</div>}<WantedBadge r={r} /></td>
                    <td><WhyCell why={r.p.why} /></td>
                    <td>{r.p.wanted.length ? r.p.wanted.slice(0, 3).map((w) => w.soDocNo).join(', ') : '-'}</td><td>-</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {!r.p.consignment && <Button variant="ghost" size="sm" onClick={() => openAssign([r.p])}>Change to DS number</Button>}
                      {(() => {
                        const tr = transferFor(r.p);
                        if (!tr) return null;
                        return (
                          <Button variant="primary" size="sm" disabled={approve.isPending}
                            title="Creates the stock transfer the same way MRP's Approve does"
                            onClick={() => approve.mutate({ moves: [{ suggestionId: tr.s.id, fromWarehouseId: r.p.warehouseId, qty: tr.qty }], sofaSets: [], notes: `Dead stock to ${tr.s.toWarehouseCode ?? ''} for ${tr.s.lines.map((l) => l.soDocNo).join(', ')}`, transferDate: todayMyt() }, {
                              onSuccess: (res) => {
                                if (res.created[0]) navigate(`/scm/stock-transfers/${res.created[0].id}`);
                                else void notify({ title: 'The transfer was not created', body: res.failed.map((f) => f.error).join('\n'), tone: 'error' });
                              },
                            })}>
                            Transfer to {tr.s.toWarehouseCode ?? 'warehouse'} for {tr.s.lines[0]?.soDocNo ?? 'order'}
                          </Button>
                        );
                      })()}
                      {!r.p.variantKey && (
                        <Button variant="ghost" size="sm"
                          onClick={() => navigate(`/scm/stock-adjustments/new?wh=${encodeURIComponent(r.p.warehouseId)}&rekey=${encodeURIComponent([r.p.itemCode, r.p.variantKey, r.p.batchNo ?? '', String(r.p.qty)].join('~'))}`)}>
                          Fill variant
                        </Button>
                      )}
                    </td>
                  </tr>
                ) : (
                  <tr key={r.t.dsNo}>
                    <td>
                      {r.t.status !== 'SHIPPED' && (
                        <input type="checkbox" checked={tickedDs.has(r.t.dsNo)} onChange={() => toggle(tickedDs, r.t.dsNo, setTickedDs)} aria-label={`Tick ${r.t.dsNo}`} />
                      )}
                    </td>
                    <td><DsLink dsNo={r.t.dsNo} />{r.t.sourceBatchNo && <div className={styles.muted}>was {r.t.sourceBatchNo}</div>}</td>
                    <td><span style={{ fontFamily: 'var(--font-mono)' }}>{r.t.itemCode}</span><div className={styles.muted}>{r.t.productName}</div></td>
                    <td>{variantKeyLabel(r.t.variantKey, '(no variant)')}</td>
                    <td>{r.t.warehouseCode ?? '-'}</td>
                    <td><strong>{r.t.rackLabel ?? '-'}</strong></td>
                    <td style={{ textAlign: 'right' }}>{Math.max(0, r.t.onHand)}</td>
                    <td style={{ textAlign: 'right' }}>{fmtSen(r.t.unitCostSen)}</td>
                    <td>{r.t.status}{r.t.matchedBy === 'hand' && <div className={styles.muted}>by hand</div>}<div><ConditionSelect tag={r.t} /></div><WantedBadge r={r} /></td>
                    <td><WhyCell why={extraOf(r).why} /></td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{r.t.soDocNo ?? '-'}</td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{r.t.doNo ?? '-'}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {r.t.status !== 'SHIPPED' && (
                        <Button variant="ghost" size="sm" disabled={dsPrint.busy} onClick={() => void dsPrint.print([r.t])}>{r.t.printCount ? 'Reprint' : 'Print'}</Button>
                      )}
                      <ChangeRackButton tag={r.t} />
                      <EditValueButton tag={r.t} />
                      <AllocateButton tag={r.t} />
                      <WriteOffButton tag={r.t} />
                      <ReturnToSupplierButton tag={r.t} />
                    </td>
                  </tr>
                )))}
              </tbody>
            </table>
          )}
        </div>
      </section>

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
                  <td>{variantKeyLabel(p.variantKey, '(no variant)')}</td>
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
