// ----------------------------------------------------------------------------
// StockAdjustmentNew — manual stock correction form at /inventory/adjustments/new.
//
// LINE-BY-LINE (owner 2026-09-18): the items section is a ROW TABLE, the same
// look/pattern as New Stock Transfer — one row per SKU, "Add Line Item" appends
// another row. Columns: SKU · Product Name · Qty · Reason · Note · delete.
// Warehouse stays ONE shared field in the header (every row adjusts the same
// location, as before / as Transfer).
//
// SIGNED QTY — the direction of the correction is the SIGN of Qty, not a toggle:
//   • positive  = INCREASE  (found / recount up)
//   • negative  = DECREASE  (write-off / damage / loss)
// There is NO Increase/Decrease control any more. On Save each row's SIGNED qty
// is sent verbatim as `qtyDelta` (the POST already takes a signed delta), and a
// row with qty 0 or no SKU is rejected.
//
// The write contract is otherwise UNCHANGED, and everything a correct stock
// write needs is preserved: an INCREASE of a sofa / bedframe still carries its
// variant attributes + batch (backend 422s otherwise), and a DECREASE still
// picks the exact open lot it takes stock out of. Those live in an expandable
// detail row under a line (shown once its warehouse + SKU are set) so the main
// table keeps the five columns above.
//
// Save posts the whole form as ONE document (BUG-66): one POST, one number
// (`HC-SA-YYMM-NNN`), and the backend writes every line's movement in a single
// statement, so a failure moves nothing.
//
// EDIT (BUG-66, Sim chose "edit everything"): /scm/stock-adjustments/:id/edit
// mounts this same form seeded from the saved document. Save sends the full
// line list; the backend moves only the difference per bucket. Each loaded line
// remembers its saved qty + bucket so the balance hint and the "Take from" cap
// count the stock this document already took as available again. The
// warehouse is fixed once saved.
//
// HOUZS VENDOR chrome: PageHeader back + Cancel/Save, header card, items card
// with the shared `styles.table`. Save → a result dialog: open the saved
// adjustment, or "New stock adjustment", which REMOUNTS the form (FreshMount) so
// nothing from the saved one carries over (staff request 2026-09-14).
// ----------------------------------------------------------------------------

import { writeFailedAs } from '../../vendor/scm/lib/mutation-error';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { computeVariantKey, type VariantAttrs } from '../../vendor/shared/variant-key';
import { fetchLastCost, type DsTag } from '../../vendor/scm/lib/dead-stock-queries';
import { printDsStickers } from '../../vendor/scm/lib/ds-print';
import { authedFetch } from '../../vendor/scm/lib/authed-fetch';
import { Save, X, Plus, AlertTriangle, Trash2 } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { AddLineButton } from '../../vendor/scm/components/AddLineButton';
import { useAddLineHotkey } from '../../vendor/scm/lib/useAddLineHotkey';
import { ADJUSTMENT_REASONS, adjustmentIncreaseErrors } from '@2990s/shared';
import { useWarehouses } from '../../vendor/scm/lib/inventory-queries';
import { bucketKey, NO_BUCKET_PICKED, poolDocBatches } from '../../vendor/scm/lib/stock-adjustment-buckets';
import { HARD_BOUND_COMPANY_ID } from '../../vendor/scm/lib/binding-mode';
import { getActiveCompanyId } from '../../lib/activeCompany';
import {
  useStockAdjustment,
  useStockAdjustmentDoc,
  useUpdateStockAdjustment,
  isStaleAdjustmentError,
  useInventoryProductBreakdown,
  useInventoryBuckets,
  type StockAdjustmentDoc,
  type StockAdjustmentLine,
  type StockAdjustmentLineInput,
} from '../../vendor/scm/lib/stock-queries';
import { useMfgProducts, type MaintenanceConfig, type SpecialAddonRow } from '../../vendor/scm/lib/mfg-products-queries';
import { sortByText } from '../../vendor/scm/lib/sort-options';
import { type FabricLite } from '../../vendor/scm/lib/fabric-queries';
import styles from './SalesOrderDetail.module.css';
import lineStyles from './StockTransferNew.module.css';
import { useColumnWidths, type ColumnWidthSpec } from './finance/useColumnWidths';
import { useColumnOrder, type ColumnOrder } from './useColumnOrder';
import { SET_TONES, applySetValues, joinSet, spreadCodes, nextSetName, setChecks, setGroupsOf, type SetValues } from './stock-adjustment-sets';
import { SkuMultiPick } from './SkuMultiPick';
import { PageHeader } from '../../components/Layout';
import { useConfirm } from '../../vendor/scm/components/ConfirmDialog';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { ActionResultDialog } from '../../vendor/scm/components/ActionResultDialog';
import { SkeletonDetailPage } from '../../vendor/scm/components/Skeleton';
import { FreshMount } from '../../lib/freshMount';
import { useAuth } from '../../auth/AuthContext';
import { useIdempotencyKey } from '../../lib/idempotency';
import { canViewProductCost } from '../../auth/salesAccess';
import { VariantAxisFields } from '../../vendor/scm/components/VariantAxisFields';
import { useVariantAxisData } from '../../vendor/scm/lib/variant-axis-data';
import { NumberInput } from '../../vendor/scm/components/NumberInput';
import { LineRackSelect } from '../../vendor/scm/components/LineRackSelect';
import { variantKeyLabel } from '../../vendor/scm/lib/variant-key-label';

const ICON = { size: 16, strokeWidth: 1.75 } as const;

type AdjustmentType = 'increase' | 'decrease';
const directionOf = (qty: number): AdjustmentType => (qty < 0 ? 'decrease' : 'increase');

let seq = 0;
const newKey = () => `adj-${Date.now()}-${seq++}`;

type LineDraft = {
  _key: string;
  itemCode: string;
  productName: string;
  qty: number;
  reasonCode: string;
  notes: string;
  itemGroup: string;
  variants: Record<string, unknown>;
  batchNo: string;
  variantKey: string;
  pickedKey: string;
  origQty: number;
  origBucketKey: string;
  storedKey: boolean;
  costRm: number | null;
  rackId: string | null;
  giveDs: boolean;
  setGroup: string;
  sourceBatchNo: string;
  /** Re-key pair (owner 2026-12-15): the write-off line this increase line follows. */
  rekeyOf: string | null;
  costAuto: boolean;
};

export const blankLine = (): LineDraft => ({
  _key: newKey(),
  itemCode: '',
  productName: '',
  qty: 1,
  reasonCode: '',
  notes: '',
  itemGroup: '',
  variants: {},
  batchNo: '',
  variantKey: '',
  pickedKey: NO_BUCKET_PICKED,
  origQty: 0,
  origBucketKey: NO_BUCKET_PICKED,
  storedKey: false,
  costRm: null,
  rackId: null,
  giveDs: false,
  setGroup: '',
  sourceBatchNo: '',
  rekeyOf: null,
  costAuto: false,
});

/** The lines a Re-key starts with: one piece out of its old (blank-variant)
 *  bucket, the same piece back in, whose variant the user then fills. */
export const rekeyLines = (p: { itemCode: string; productName: string; variantKey: string; batchNo: string | null; qty: number } | null): LineDraft[] => {
  const out: LineDraft = {
    ...blankLine(), itemCode: p?.itemCode ?? '', productName: p?.productName ?? '', qty: -(p?.qty ?? 1), reasonCode: 'COUNT',
    variantKey: p?.variantKey ?? '', batchNo: p?.batchNo ?? '',
    pickedKey: p ? bucketKey({ variant_key: p.variantKey, batch_no: p.batchNo }) : NO_BUCKET_PICKED,
  };
  return [out, { ...blankLine(), itemCode: out.itemCode, productName: out.productName, qty: p?.qty ?? 1, reasonCode: 'COUNT', rekeyOf: out._key }];
};

const lineFromDoc = (l: StockAdjustmentLine): LineDraft => {
  const key = bucketKey({ variant_key: l.variant_key, batch_no: l.batch_no });
  return {
    _key: newKey(),
    itemCode: l.item_code,
    productName: l.product_name ?? '',
    qty: l.qty,
    reasonCode: l.reason_code ?? '',
    notes: l.notes ?? '',
    itemGroup: l.item_group ?? '',
    variants: l.variants ?? {},
    batchNo: l.batch_no ?? '',
    variantKey: l.variant_key,
    pickedKey: l.qty < 0 ? key : NO_BUCKET_PICKED,
    origQty: l.qty,
    origBucketKey: key,
    storedKey: true,
    costRm: null,
    rackId: l.rack_id ?? null,
    giveDs: false,
    setGroup: '',
    sourceBatchNo: '',
    rekeyOf: null,
    costAuto: false,
  };
};

export const lineInput = (it: LineDraft): StockAdjustmentLineInput => {
  const hasVariantGroup = it.itemGroup === 'sofa' || it.itemGroup === 'bedframe';
  const isDecrease = directionOf(it.qty) === 'decrease';
  return {
    itemCode: it.itemCode.trim(),
    productName: it.productName.trim() || undefined,
    qty: it.qty,
    reasonCode: it.reasonCode,
    notes: it.notes.trim() || undefined,
    itemGroup: hasVariantGroup || it.storedKey ? it.itemGroup || undefined : undefined,
    variants: !isDecrease && (hasVariantGroup || it.storedKey) ? it.variants : undefined,
    batchNo: it.giveDs && !isDecrease ? undefined : it.batchNo.trim() || undefined,
    variantKey: isDecrease ? (it.variantKey || undefined) : (it.storedKey ? it.variantKey : undefined),
    unitCostSen: !isDecrease && it.costRm != null && it.costRm > 0 ? Math.round(it.costRm * 100) : undefined,
    rackId: it.rackId,
    ...(it.giveDs && !isDecrease ? { giveDs: true } : {}),
    ...(it.giveDs && !isDecrease && it.setGroup ? { setGroup: it.setGroup } : {}),
    ...(it.giveDs && !isDecrease && it.sourceBatchNo.trim() ? { sourceBatchNo: it.sourceBatchNo.trim() } : {}),
  };
};

type LineState = { willGoNegative: boolean; needsBucketPick: boolean };

const NEW_SET = '__new_set__';

const LINE_COLUMNS: ReadonlyArray<{ label: string; right?: boolean }> = [
  { label: 'SKU *' },
  { label: 'Product Name' },
  { label: 'Qty * (±)', right: true },
  { label: 'Unit cost (RM)', right: true },
  { label: 'Rack' },
  { label: 'DS no.' },
  { label: 'Reason *' },
  { label: 'Note' },
  { label: 'Set' },
  { label: '' },
];

/** Same drag-to-resize table as New Stock Transfer (#6345); kept per browser in fin-adj-cw. */
const LINE_WIDTHS: ColumnWidthSpec = {
  defaults: ['170px', 'minmax(150px,1fr)', '80px', '100px', '150px', '80px', '130px', '120px', '110px', '40px'],
  min: [120, 120, 70, 90, 120, 70, 120, 100, 100, 40],
  fit: [true, true, false, false, true, false, false, true, false, false],
  gap: 0,
  pad: 0,
};

const RED = 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))';

const blockStyle = (tone: string | undefined): React.CSSProperties => ({
  background: 'var(--c-cream)',
  border: '1px solid var(--line)',
  borderLeft: tone ? `4px solid ${tone}` : '1px solid var(--line)',
  borderRadius: 'var(--radius-md)',
  padding: 'var(--space-2) var(--space-3)',
});

const blockTitle: React.CSSProperties = {
  fontFamily: 'var(--font-button)', fontSize: 'var(--fs-11)', fontWeight: 700,
  letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--fg-muted)', marginBottom: 'var(--space-1)',
};

function VariantBlock({
  title, tone, itemGroup, variants, onVariants, giveDs, batch, onBatch, maint, fabrics, specialsPools, codeLabel,
}: {
  title: string;
  tone: string | undefined;
  itemGroup: string;
  variants: Record<string, unknown>;
  onVariants: (v: Record<string, unknown>) => void;
  giveDs: boolean;
  batch: string;
  onBatch: (v: string) => void;
  maint: MaintenanceConfig;
  fabrics: FabricLite[];
  specialsPools: { bedframe: SpecialAddonRow[]; sofa: SpecialAddonRow[] };
  codeLabel: string;
}) {
  const batchField = giveDs ? (
    <label className={styles.field}>
      <span className={styles.fieldLabel}>Original batch / PO</span>
      <input
        type="text"
        value={batch}
        onChange={(e) => onBatch(e.target.value)}
        placeholder="e.g. HC-PO-009364 (optional)"
        title='The PO or PCO these goods came from. The DS number replaces the batch; this is kept on the sticker and the DS page as "was ...".'
        className={styles.fieldInput}
        aria-label={`Original batch or PO for ${codeLabel}`}
      />
    </label>
  ) : (
    <label className={styles.field}>
      <span className={styles.fieldLabel}>Batch Number{itemGroup === 'sofa' ? ' *' : ''}</span>
      <input
        type="text"
        value={batch}
        onChange={(e) => onBatch(e.target.value)}
        placeholder="Lot / batch label"
        title={itemGroup === 'sofa' ? "Required: sofa stock can't be allocated to an order without a batch." : 'Lot / batch label for this found stock'}
        className={styles.fieldInput}
        aria-label={`Batch number for ${codeLabel}`}
      />
    </label>
  );
  return (
    <div style={blockStyle(tone)}>
      <div style={blockTitle}>{title}</div>
      <VariantAxisFields itemGroup={itemGroup} variants={variants} maint={maint} fabrics={fabrics} specialsPools={specialsPools}
        onChange={onVariants} trailing={batchField} />
    </div>
  );
}

function AdjustmentLineRow({
  line, warehouseId, allSkus, maint, fabrics, specialsPools, setLine, removeLine, canRemove, reportState, canEnterCost, co, setGroups, setPcs, onNewSet,
  onJoinSet, onPickMany, multiPick,
}: {
  co: ColumnOrder;
  setGroups: string[];
  setPcs: ReadonlyMap<string, number>;
  onNewSet: (key: string) => void;
  onJoinSet: (key: string, group: string) => void;
  onPickMany: (key: string, codes: string[]) => void;
  multiPick: boolean;
  line: LineDraft;
  warehouseId: string;
  allSkus: Array<{ id: string | number; code: string; name: string; category?: string }>;
  maint: MaintenanceConfig | null;
  fabrics: FabricLite[];
  specialsPools: { bedframe: SpecialAddonRow[]; sofa: SpecialAddonRow[] };
  setLine: (key: string, patch: Partial<LineDraft>) => void;
  removeLine: (key: string) => void;
  canRemove: boolean;
  reportState: (key: string, state: LineState) => void;
  canEnterCost: boolean;
}) {
  const type = directionOf(line.qty);
  const magnitude = Math.abs(line.qty);

  const bucketsQ = useInventoryBuckets(line.itemCode || null, warehouseId || null);
  const credit = line.origQty < 0 ? -line.origQty : 0;
  const buckets = useMemo(() => {
    const pools = getActiveCompanyId() === HARD_BOUND_COMPANY_ID;
    const open = poolDocBatches(bucketsQ.data ?? [], pools).map((b) => (
      credit && bucketKey(b) === line.origBucketKey ? { ...b, qty: b.qty + credit } : b
    ));
    if (credit && !open.some((b) => bucketKey(b) === line.origBucketKey)) {
      const [variant_key, batch_no] = JSON.parse(line.origBucketKey) as [string, string | null];
      open.push({ warehouse_id: warehouseId, variant_key, batch_no, product_name: line.productName || null, qty: credit });
    }
    return open;
  }, [bucketsQ.data, credit, line.origBucketKey, line.productName, warehouseId]);
  const breakdown  = useInventoryProductBreakdown(line.itemCode || null);

  const currentBalance: number | null = useMemo(() => {
    if (!warehouseId || !line.itemCode) return null;
    const balances = breakdown.data?.balances ?? [];
    const row = balances.find((b) =>
      b.warehouse_id === warehouseId && b.item_code === line.itemCode,
    );
    if (!row) return breakdown.isLoading ? null : 0;
    return row.qty ?? 0;
  }, [warehouseId, line.itemCode, breakdown.data, breakdown.isLoading]);

  const resultingBalance: number | null = currentBalance == null ? null : currentBalance + line.qty - line.origQty;
  const willGoNegative = resultingBalance != null && resultingBalance < 0;
  const needsBucketPick = type === 'decrease' && buckets.length > 0 && line.pickedKey === NO_BUCKET_PICKED;

  useEffect(() => {
    reportState(line._key, { willGoNegative, needsBucketPick });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reportState is a stable parent callback (useCallback); including it would re-fire every render for no behavioural change.
  }, [line._key, willGoNegative, needsBucketPick]);

  const onPickSku = (code: string) => {
    const sku = allSkus.find((p) => p.code === code);
    setLine(line._key, {
      itemCode: code,
      productName: sku?.name ?? '',
      itemGroup: sku?.category ? sku.category.toLowerCase() : '',
      variants: line.setGroup ? line.variants : {},
      batchNo: '',
      variantKey: '',
      pickedKey: NO_BUCKET_PICKED,
      origQty: 0,
      origBucketKey: NO_BUCKET_PICKED,
      storedKey: false,
    });
  };

  const hasVariantGroup = line.itemGroup === 'sofa' || line.itemGroup === 'bedframe';
  const onPickBucket = (key: string) => {
    const b = buckets.find((x) => bucketKey(x) === key);
    if (!b) { setLine(line._key, { pickedKey: key, variantKey: '', batchNo: '' }); return; }
    setLine(line._key, {
      pickedKey: key,
      variantKey: b.variant_key,
      batchNo: b.batch_no ?? '',
      qty: -Math.min(magnitude || 1, b.qty),
    });
  };

  const bucketQtyCap = useMemo(() => {
    if (type !== 'decrease' || line.pickedKey === NO_BUCKET_PICKED) return null;
    const b = buckets.find((x) => bucketKey(x) === line.pickedKey);
    return b ? b.qty : null;
  }, [type, line.pickedKey, buckets]);

  const canSet = line.giveDs && line.itemGroup === 'sofa' && line.qty > 0 && !line.storedKey;
  const setTone = line.setGroup ? SET_TONES[setGroups.indexOf(line.setGroup) % SET_TONES.length] : undefined;
  const ownVariants = type === 'increase' && hasVariantGroup && Boolean(maint) && !line.setGroup;
  const showDetail = Boolean(line.itemCode) && (ownVariants || type === 'decrease' || willGoNegative);
  const codeLabel = line.itemCode || 'line';

  return (
    <>
      <tr data-cw-row="">
        {co.cells([
          <td>
            <SkuMultiPick
              value={line.itemCode}
              skus={allSkus}
              onType={onPickSku}
              onPickMany={(codes) => onPickMany(line._key, codes)}
              multi={multiPick}
              className={styles.fieldInput}
              ariaLabel={`SKU for ${codeLabel}`}
            />
          </td>,
          <td>
            <input
              type="text"
              value={line.productName}
              onChange={(e) => setLine(line._key, { productName: e.target.value })}
              placeholder="(auto-filled — editable)"
              className={styles.fieldInput}
              style={{ background: 'var(--c-cream)', color: 'var(--c-ink)' }}
            />
          </td>,
          <td className={styles.tableRight}>
            <NumberInput
              value={line.qty}
              sign="signed"
              decimal={false}
              onValueChange={(n) => {
                let q = n ?? 0;
                if (q < 0 && bucketQtyCap != null) q = Math.max(q, -bucketQtyCap);
                setLine(line._key, { qty: q });
              }}
              className={styles.fieldInput}
              aria-label={`Qty for ${line.itemCode || 'line'}`}
              title="Positive = increase (found / recount up); negative = decrease (write-off / damage / loss)"
              style={{
                textAlign: 'right',
                fontFamily: 'var(--font-mono)',
                color: line.qty < 0 ? RED : 'var(--c-ink)',
              }}
            />
            {warehouseId && line.itemCode && (
              <div
                className={lineStyles.balanceHint}
                aria-label={`Balance for ${codeLabel}`}
                title={line.origQty !== 0
                  ? `Balance here now ${currentBalance ?? 0}, less ${line.origQty} this adjustment already moved, plus this line = after saving`
                  : 'Balance in this warehouse now → after this line'}
                style={{ color: willGoNegative ? RED : undefined }}
              >
                {breakdown.isLoading || currentBalance == null ? '…'
                  : line.qty !== 0 && resultingBalance != null
                    ? `${currentBalance.toLocaleString('en-MY')} → ${resultingBalance.toLocaleString('en-MY')}`
                    : `Bal ${currentBalance.toLocaleString('en-MY')}`}
              </div>
            )}
          </td>,
          <td className={canEnterCost && line.qty > 0 ? styles.tableRight : `${styles.tableRight} ${lineStyles.textCell}`}>
            {canEnterCost && line.qty > 0 ? (
              <NumberInput
                value={line.costRm}
                sign="unsigned"
                decimal
                onValueChange={(n) => setLine(line._key, { costRm: n, costAuto: false })}
                className={styles.fieldInput}
                placeholder={line.rekeyOf ? 'Same as the line out' : 'Current cost'}
                aria-label={`Unit cost (RM) for ${line.itemCode || 'line'}`}
                title="Unit cost of the found stock, in RM. Blank = the cost this item already carries here."
                style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}
              />
            ) : <span className={styles.muted}>—</span>}
          </td>,
          <td className={line.qty !== 0 ? undefined : lineStyles.textCell}>
            {line.qty !== 0 ? (
              <LineRackSelect
                warehouseId={warehouseId}
                value={line.rackId}
                onChange={(rackId) => setLine(line._key, { rackId })}
                ariaLabel={line.qty < 0 ? `Rack to take ${line.itemCode || 'line'} from` : `Rack for ${line.itemCode || 'line'}`}
                className={styles.fieldInput}
              />
            ) : <span className={styles.muted}>—</span>}
          </td>,
          <td style={{ textAlign: 'center' }}>
            {line.qty > 0 && !line.storedKey ? (
              <input
                type="checkbox"
                checked={line.giveDs}
                onChange={(e) => setLine(line._key, { giveDs: e.target.checked, ...(e.target.checked ? { batchNo: '' } : { setGroup: '' }) })}
                aria-label={`Give DS number for ${line.itemCode || 'line'}`}
                title="Each piece gets its own DS number, assigned automatically when you save"
              />
            ) : <span className={styles.muted}>—</span>}
          </td>,
          <td>
            <select
              value={line.reasonCode}
              onChange={(e) => setLine(line._key, { reasonCode: e.target.value })}
              className={styles.fieldInput}
              aria-label={`Reason for ${line.itemCode || 'line'}`}
            >
              <option value="">— Pick a reason —</option>
              {sortByText(ADJUSTMENT_REASONS).map((r) => (
                <option key={r.code} value={r.code}>{r.label}</option>
              ))}
            </select>
          </td>,
          <td>
            <input
              type="text"
              value={line.notes}
              onChange={(e) => setLine(line._key, { notes: e.target.value })}
              placeholder="(optional) — e.g. 'Lot #4, water damage'"
              className={styles.fieldInput}
            />
          </td>,
          <td>
            {canSet ? (
              <div style={{ borderLeft: setTone ? `4px solid ${setTone}` : '4px solid transparent', paddingLeft: 6 }}>
                <select
                  value={line.setGroup}
                  onChange={(e) => (e.target.value === NEW_SET ? onNewSet(line._key) : onJoinSet(line._key, e.target.value))}
                  className={styles.fieldInput}
                  aria-label={`Sofa set for ${line.itemCode || 'line'}`}
                  title="Lines in one set share one DS number; stickers print 1/n"
                >
                  <option value="">Single piece</option>
                  {setGroups.map((g) => <option key={g} value={g}>{g}</option>)}
                  <option value={NEW_SET}>+ New set</option>
                </select>
                {line.setGroup && (
                  <span className={styles.muted} style={{ fontSize: 'var(--fs-11)' }}>
                    {line.setGroup} · {setPcs.get(line.setGroup) ?? 0} pcs
                  </span>
                )}
              </div>
            ) : <span className={styles.muted}>—</span>}
          </td>,
          <td>
            <span className={`${styles.actionsCell} ${lineStyles.actionCell}`}>
              <button
                type="button"
                onClick={() => removeLine(line._key)}
                className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
                disabled={!canRemove}
                title="Remove line"
              >
                <Trash2 size={14} strokeWidth={1.75} />
              </button>
            </span>
          </td>
        ])}
      </tr>

      {showDetail && (
        <tr>
          <td colSpan={LINE_COLUMNS.length} className={lineStyles.detailCell}>
            {ownVariants && maint && (
              <VariantBlock
                title={`${line.itemGroup} variants · ${codeLabel}`}
                tone={undefined}
                itemGroup={line.itemGroup}
                variants={line.variants}
                onVariants={(variants) => setLine(line._key, { storedKey: false, variants })}
                giveDs={line.giveDs}
                batch={line.giveDs ? line.sourceBatchNo : line.batchNo}
                onBatch={(v) => setLine(line._key, line.giveDs ? { sourceBatchNo: v } : { batchNo: v })}
                maint={maint}
                fabrics={fabrics}
                specialsPools={specialsPools}
                codeLabel={codeLabel}
              />
            )}

            {type === 'decrease' && (
              <div style={{ maxWidth: 480 }}>
                {bucketsQ.isLoading ? (
                  <span style={{ fontSize: 'var(--fs-13)', color: 'var(--fg-muted)' }}>Loading open stock…</span>
                ) : buckets.length === 0 ? (
                  <span style={{ fontSize: 'var(--fs-13)', color: 'var(--fg-muted)' }}>No open stock to take from.</span>
                ) : (
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>Take from *</span>
                    <select
                      value={line.pickedKey}
                      onChange={(e) => onPickBucket(e.target.value)}
                      className={styles.fieldInput}
                      aria-label={`Take from for ${codeLabel}`}
                    >
                      <option value={NO_BUCKET_PICKED}>— Pick which batch / variant —</option>
                      {sortByText(buckets).map((b) => (
                        <option key={bucketKey(b)} value={bucketKey(b)}>
                          {(b.batch_no || 'No batch')} · {variantKeyLabel(b.variant_key, 'plain')} · {b.qty} PCS
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}

            {willGoNegative && (
              <div style={{
                marginTop: ownVariants || type === 'decrease' ? 'var(--space-2)' : 0,
                padding: 'var(--space-1) var(--space-3)',
                background: 'rgba(184, 51, 31, 0.08)',
                border: `1px solid ${RED}`,
                borderRadius: 'var(--radius-md)',
                fontSize: 'var(--fs-12)',
                color: RED,
                display: 'flex', alignItems: 'center', gap: 'var(--space-2)',
              }}>
                <AlertTriangle size={14} strokeWidth={1.75} />
                <span>
                  This takes the warehouse balance to <strong>{resultingBalance}</strong> (below zero). You'll be asked to confirm on Save.
                </span>
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

/** The one variant block of a sofa set, under its last line: every line of the set carries what is picked here (owner 2026-12-16, "like SO"). */
function SetVariantRow({
  group, members, tone, maint, fabrics, specialsPools, onSetValues,
}: {
  group: string;
  members: LineDraft[];
  tone: string | undefined;
  maint: MaintenanceConfig;
  fabrics: FabricLite[];
  specialsPools: { bedframe: SpecialAddonRow[]; sofa: SpecialAddonRow[] };
  onSetValues: (group: string, values: Partial<SetValues>) => void;
}) {
  const first = members[0]!;
  const codes = members.map((m) => m.itemCode).filter(Boolean);
  return (
    <tr>
      <td colSpan={LINE_COLUMNS.length} className={lineStyles.detailCell}>
        <VariantBlock
          title={`${group} variants · ${codes.length} line${codes.length === 1 ? '' : 's'}${codes.length ? ` · ${codes.join(', ')}` : ''}`}
          tone={tone}
          itemGroup="sofa"
          variants={first.variants}
          onVariants={(variants) => onSetValues(group, { variants })}
          giveDs
          batch={first.sourceBatchNo}
          onBatch={(sourceBatchNo) => onSetValues(group, { sourceBatchNo })}
          maint={maint}
          fabrics={fabrics}
          specialsPools={specialsPools}
          codeLabel={group}
        />
      </td>
    </tr>
  );
}

export const StockAdjustmentNew = () => (
  <FreshMount>{(startNew) => <StockAdjustmentForm onStartNew={startNew} existing={null} />}</FreshMount>
);

export const StockAdjustmentEdit = () => {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const docQ = useStockAdjustmentDoc(id || null);
  if (docQ.isLoading) return <SkeletonDetailPage />;
  if (!docQ.data) {
    return (
      <div className="space-y-4">
        <PageHeader back eyebrow="Inventory" title="Stock adjustment not found" />
        <Button variant="ghost" size="md" onClick={() => navigate('/scm/stock-adjustments')}>Back to stock adjustments</Button>
      </div>
    );
  }
  return <StockAdjustmentForm key={docQ.data.updated_at} onStartNew={() => navigate('/scm/stock-adjustments/new')} existing={docQ.data} />;
};

const StockAdjustmentForm = ({ onStartNew, existing }: { onStartNew: () => void; existing: StockAdjustmentDoc | null }) => {
  const navigate = useNavigate();
  const create = useStockAdjustment();
  const update = useUpdateStockAdjustment(existing?.id ?? '');
  const idempotencyKey = useIdempotencyKey();
  const askConfirm = useConfirm();
  const notify = useNotify();
  const [saved, setSaved] = useState<{ id: string; adjustmentNo: string } | null>(null);
  const [resultOpen, setResultOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [params] = useSearchParams();
  const [warehouseId, setWarehouseId] = useState<string>(existing?.warehouse_id ?? (params.get('wh') ?? ''));
  const [notes, setNotes] = useState<string>(existing?.notes ?? '');
  const addStockMode = !existing && params.get('mode') === 'addstock';
  const rekeyParam = existing ? null : params.get('rekey');
  const dsLine = (): LineDraft => (addStockMode ? { ...blankLine(), giveDs: true, reasonCode: 'FOUND' } : blankLine());
  const [lines, setLines] = useState<LineDraft[]>(() => {
    if (existing?.lines.length) return existing.lines.map(lineFromDoc);
    if (rekeyParam) {
      const [itemCode = '', variantKey = '', batchNo = '', qty = '1'] = rekeyParam.split('~');
      return rekeyLines({ itemCode, productName: '', variantKey, batchNo: batchNo || null, qty: Math.max(1, Number(qty) || 1) });
    }
    return [dsLine()];
  });

  const warehouses = useWarehouses();
  const allSkus    = useMfgProducts();
  const canEnterCost = canViewProductCost(useAuth().user);
  const cw = useColumnWidths('adj', LINE_WIDTHS);
  const co = useColumnOrder('adj', LINE_COLUMNS.length, 1, 1);

  const { maint, fabrics, specialsPools } = useVariantAxisData();

  const setLine = useCallback((key: string, patch: Partial<LineDraft>) => {
    setLines((cur) => cur.map((it) => {
      if (it._key === key) return { ...it, ...patch };
      if (it.rekeyOf === key && ('itemCode' in patch || 'qty' in patch)) {
        const src = { ...cur.find((x) => x._key === key)!, ...patch };
        return { ...it, itemCode: src.itemCode, productName: src.productName, itemGroup: src.itemGroup, qty: Math.max(1, -src.qty) };
      }
      return it;
    }));
  }, []);

  const addLine = () => setLines((cur) => [...cur, dsLine()]);
  const setGroups = setGroupsOf(lines);
  const setPcs = new Map(setGroups.map((g) => [g, lines.filter((l) => l.setGroup === g && l.itemCode.trim()).reduce((n, l) => n + Math.max(0, l.qty), 0)]));
  const newSetFor = (key: string) => setLines((cur) => { const g = nextSetName(cur); return cur.map((l) => (l._key === key ? { ...l, setGroup: g } : l)); });
  const addSet = () => setLines((cur) => { const g = nextSetName(cur); return [...cur, { ...dsLine(), setGroup: g }, { ...dsLine(), setGroup: g }]; });
  const addRekey = () => setLines((cur) => [...cur.filter((l) => l.itemCode.trim()), ...rekeyLines(null)]);
  const joinSetFor = (key: string, group: string) => setLines((cur) => joinSet(cur, key, group));
  const setSetValues = (group: string, values: Partial<SetValues>) => setLines((cur) => applySetValues(cur, group, values));
  const pickMany = (key: string, codes: string[]) => setLines((cur) => {
    const skus = allSkus.data ?? [];
    const anchor = cur.find((l) => l._key === key);
    if (!anchor || !codes.length || anchor.rekeyOf || cur.some((l) => l.rekeyOf === key)) return cur;
    const skuFields = (code: string) => {
      const sku = skus.find((p) => p.code === code);
      return { itemCode: code, productName: sku?.name ?? '', itemGroup: sku?.category ? sku.category.toLowerCase() : '' };
    };
    return spreadCodes(cur, key, codes, !skus.some((p) => p.code === anchor.itemCode), (code) => skuFields(code).itemGroup === 'sofa',
      (l, code) => ({
        ...l, ...skuFields(code), qty: anchor.qty !== 0 ? anchor.qty : l.qty, variants: l.setGroup ? l.variants : {}, batchNo: '', variantKey: '',
        pickedKey: NO_BUCKET_PICKED, origQty: 0, origBucketKey: NO_BUCKET_PICKED, storedKey: false,
      }),
      (code) => ({
        ...dsLine(), ...skuFields(code),
        qty: anchor.qty !== 0 ? anchor.qty : 1, reasonCode: anchor.reasonCode || dsLine().reasonCode, rackId: anchor.rackId, giveDs: anchor.giveDs,
      }));
  });

  useEffect(() => {
    const skus = allSkus.data ?? [];
    if (!skus.length) return;
    setLines((cur) => {
      let changed = false;
      const next = cur.map((l) => {
        if (!l.itemCode || l.itemGroup) return l;
        const sku = skus.find((p) => p.code === l.itemCode);
        if (!sku) return l;
        changed = true;
        return { ...l, productName: l.productName || sku.name, itemGroup: sku.category ? sku.category.toLowerCase() : '' };
      });
      return changed ? next : cur;
    });
  }, [allSkus.data]);

  const costAsked = useRef(new Map<string, string>());
  useEffect(() => {
    for (const l of lines) {
      if (!l.giveDs || l.rekeyOf || !l.itemCode || l.qty <= 0 || (l.costRm != null && !l.costAuto)) continue;
      const vk = computeVariantKey(l.itemGroup, l.variants as VariantAttrs);
      const ask = `${l.itemCode}|${vk}`;
      if (costAsked.current.get(l._key) === ask) continue;
      costAsked.current.set(l._key, ask);
      fetchLastCost(l.itemCode, vk).then((r) => {
        if (r.unitCostSen == null) return;
        setLines((cur) => cur.map((x) => (x._key === l._key && (x.costRm == null || x.costAuto) ? { ...x, costRm: r.unitCostSen! / 100, costAuto: true } : x)));
      }, (e: unknown) => { costAsked.current.delete(l._key); writeFailedAs('The last cost could not be read')(e); });
    }
  }, [lines]);
  useAddLineHotkey(addLine, !saved);

  const [lineStateByKey, setLineStateByKey] = useState<Partial<Record<string, LineState>>>({});
  const reportState = useCallback((key: string, state: LineState) => {
    setLineStateByKey((prev) => {
      const before = prev[key];
      if (before && before.willGoNegative === state.willGoNegative && before.needsBucketPick === state.needsBucketPick) return prev;
      return { ...prev, [key]: state };
    });
  }, []);

  const removeLine = (key: string) => {
    setLines((cur) => (cur.length <= 1 ? cur : cur.filter((it) => it._key !== key)));
    setLineStateByKey((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const validLines = lines.filter((it) => it.itemCode.trim() && Number.isFinite(it.qty) && it.qty !== 0 && it.reasonCode);
  const blockedLines = validLines.filter((it) => lineStateByKey[it._key]?.needsBucketPick);
  const anyNegative = validLines.some((it) => lineStateByKey[it._key]?.willGoNegative);

  const canSave = Boolean(warehouseId) && validLines.length > 0 && blockedLines.length === 0 && !submitting;

  const onSave = async () => {
    if (!warehouseId || validLines.length === 0) {
      void notify({ title: 'Pick a Warehouse and fill in at least one line (SKU, Qty, Reason) before saving.', tone: 'error' });
      return;
    }
    for (const it of validLines) {
      const hasVariantGroup = it.itemGroup === 'sofa' || it.itemGroup === 'bedframe';
      const unchanged = it.storedKey && it.qty === it.origQty;
      if (directionOf(it.qty) === 'increase' && hasVariantGroup && !unchanged) {
        const errs = adjustmentIncreaseErrors(it.itemGroup, it.variants, it.giveDs ? 'DS' : it.batchNo, it.itemCode);
        if (errs.length > 0) {
          void notify({ title: `"${it.itemCode}" can't be saved yet`, body: errs.join('\n'), tone: 'error' });
          return;
        }
      }
    }
    const sets = setChecks(validLines);
    if (sets.errors.length) {
      void notify({ title: 'Check the sofa sets', body: sets.errors.join('\n'), tone: 'error' });
      return;
    }
    if (sets.warnings.length) {
      const ok = await askConfirm({ title: 'These sets look mixed', body: `${sets.warnings.join('\n')}\nSave them as sets anyway?`, confirmLabel: 'Save anyway', danger: false });
      if (!ok) return;
    }
    if (blockedLines.length > 0) {
      void notify({
        title: 'Pick which batch or variant the stock comes out of',
        body: blockedLines.map((it) => `"${it.itemCode}" has more than one open batch.`).join('\n'),
        tone: 'error',
      });
      return;
    }
    if (anyNegative) {
      const proceed = await askConfirm({
        title: 'This will push a balance below zero',
        body: 'Check the balance under each Qty: a line shown in red goes below zero. That usually means stock arrived without a Goods Received Note, or the wrong warehouse is selected.',
        confirmLabel: 'Save anyway',
        danger: true,
      });
      if (!proceed) return;
    }

    setSubmitting(true);
    try {
      const body = { notes: notes.trim() || undefined, lines: validLines.map(lineInput) };
      if (existing) {
        await update.mutateAsync({ ...body, notes: notes.trim() || null, expectedUpdatedAt: existing.updated_at });
        setSaved({ id: existing.id, adjustmentNo: existing.adjustment_no });
      } else {
        const r = await create.mutateAsync({ warehouseId, ...body, idempotencyKey });
        setSaved({ id: r.id, adjustmentNo: r.adjustmentNo });
        if (r.dsNumbers?.length) {
          void authedFetch<{ tags: DsTag[] }>(`/dead-stock/tags?doc=${encodeURIComponent(r.id)}`)
            .then((x) => printDsStickers(x.tags)).catch(writeFailedAs(`${r.adjustmentNo} was saved, but its DS stickers could not be loaded; print them from Dead & Extra Stock`));
        }
      }
      setResultOpen(true);
    } catch (err) {
      if (existing && isStaleAdjustmentError(err)) {
        void notify({
          title: `${existing.adjustment_no} was changed by someone else`,
          body: 'Your changes were not saved and no stock was moved. Reload the page to see the latest version, then make your edit again.',
          tone: 'error',
        });
        return;
      }
      void notify({
        title: existing ? `Couldn't save ${existing.adjustment_no}` : "Couldn't save this stock adjustment",
        body: `${err instanceof Error ? err.message : 'Something went wrong.'} No stock was moved and your entries are still on this screen — please try again.`,
        tone: 'error',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const openSaved = () => (saved ? navigate(`/scm/stock-adjustments/${saved.id}`) : navigate('/scm/stock-adjustments'));
  const cancelTo = existing ? `/scm/stock-adjustments/${existing.id}` : '/scm/stock-adjustments';

  return (
    <div className="space-y-4">
      <PageHeader back
        eyebrow="Inventory"
        title={existing ? `Edit ${existing.adjustment_no}` : addStockMode ? 'Add stock' : 'New Stock Adjustment'}
        actions={
          saved ? (
            <div className={styles.actions}>
              <Button variant="ghost" size="md" onClick={onStartNew}>
                <Plus {...ICON} /> New stock adjustment
              </Button>
              <Button variant="primary" size="md" onClick={openSaved}>
                Open {saved.adjustmentNo}
              </Button>
            </div>
          ) : (
            <div className={styles.actions}>
              <Button variant="ghost" size="md" onClick={() => navigate(cancelTo)}>
                <X {...ICON} /> Cancel
              </Button>
              {!existing && (
                <Button variant="ghost" size="md" onClick={addRekey}
                  title="Take a piece out of its old variant and bring it back in with its full variant, at the same cost">
                  Re-key variant
                </Button>
              )}
              <Button variant="primary" size="md" onClick={onSave} disabled={!canSave || submitting}>
                <Save {...ICON} />
                {submitting ? 'Saving…' : existing ? 'Save Changes' : 'Save Adjustment'}
              </Button>
            </div>
          )
        }
      />

      <fieldset disabled={Boolean(saved)} className="space-y-4" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>

      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2 className={styles.cardTitle}>Warehouse</h2>
        </div>
        <div className={styles.cardBody}>
          <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
            <label className={styles.field} style={{ width: 320, maxWidth: '100%' }}>
              <span className={styles.fieldLabel}>Warehouse *</span>
              <select
                value={warehouseId}
                onChange={(e) => { setWarehouseId(e.target.value); setLines((ls) => ls.map((l) => ({ ...l, rackId: null }))); }}
                className={styles.fieldInput}
                disabled={Boolean(existing)}
                title={existing ? 'The warehouse of a saved adjustment cannot change' : undefined}
              >
                <option value="">— Pick a warehouse —</option>
                {sortByText(warehouses.data ?? []).map((w) => (
                  <option key={w.id} value={w.id}>{w.code}</option>
                ))}
              </select>
            </label>
            <label className={styles.field} style={{ flex: 1, minWidth: 240 }}>
              <span className={styles.fieldLabel}>Notes</span>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="(optional) — what this adjustment is for"
                className={styles.fieldInput}
              />
            </label>
          </div>
        </div>
      </section>

      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2 className={styles.cardTitle}>Items</h2>
          <div className={styles.actions}>
            {addStockMode && <Button variant="ghost" size="md" onClick={addSet}><Plus {...ICON} /> Add sofa set</Button>}
            <AddLineButton variant="ghost" onClick={addLine} />
          </div>
        </div>
        <div className={styles.cardBody}>
          <p style={{ margin: '0 0 var(--space-3)', fontSize: 'var(--fs-13)', color: 'var(--fg-muted)' }}>
            Qty is signed: a <strong style={{ color: 'var(--c-ink)' }}>positive</strong> number increases stock
            (found / recount up), a <strong style={{ color: 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))' }}>negative</strong> number
            decreases it (write-off / damage / loss).
            {existing && ' Saving moves only the difference from what this adjustment already moved.'}
          </p>
          <div className={lineStyles.scroll}>
          <table
            className={`${styles.table} ${styles.tableOwnWidths} ${lineStyles.lines} ${lineStyles.aligned}`}
            data-cw-root="adj"
            aria-label="Adjustment lines"
            style={{ width: cw.tableWidth, minWidth: cw.minWidth }}
          >
            <colgroup>
              {co.order.map((i) => (
                <col key={LINE_COLUMNS[i]!.label || 'actions'} data-cw-col={i} style={{ width: cw.col(i) }} />
              ))}
            </colgroup>
            <thead>
              <tr data-cw-row="">
                {co.order.map((i) => LINE_COLUMNS[i]!).map((c, pos) => { const i = co.order[pos]!; return (
                  <th key={c.label || 'actions'} data-cw-cell={i} data-cw-i={i} className={lineStyles.headCell}
                      style={c.right ? { textAlign: 'right' } : undefined} {...co.head(i)}>
                    <span data-cw-lbl="">{c.label}</span>
                    {i < LINE_COLUMNS.length - 1 && (
                      <span className={lineStyles.resize} {...cw.handle(i)}>
                        <span className={lineStyles.resizeLine} />
                      </span>
                    )}
                  </th>
                ); })}
              </tr>
            </thead>
            <tbody>
              {lines.map((ln, idx) => (
                <Fragment key={ln._key}>
                <AdjustmentLineRow
                  line={ln}
                  warehouseId={warehouseId}
                  allSkus={allSkus.data ?? []}
                  maint={maint}
                  fabrics={fabrics}
                  specialsPools={specialsPools}
                  setLine={setLine}
                  removeLine={removeLine}
                  canRemove={lines.length > 1}
                  reportState={reportState}
                  canEnterCost={canEnterCost}
                  co={co}
                  setGroups={setGroups}
                  setPcs={setPcs}
                  onNewSet={newSetFor}
                  onJoinSet={joinSetFor}
                  onPickMany={pickMany}
                  multiPick={!ln.rekeyOf && !lines.some((l) => l.rekeyOf === ln._key)}
                />
                {ln.setGroup && maint && !lines.slice(idx + 1).some((l) => l.setGroup === ln.setGroup)
                  && lines.some((l) => l.setGroup === ln.setGroup && l.itemGroup === 'sofa') && (
                  <SetVariantRow
                    group={ln.setGroup}
                    members={lines.filter((l) => l.setGroup === ln.setGroup)}
                    tone={SET_TONES[setGroups.indexOf(ln.setGroup) % SET_TONES.length]}
                    maint={maint}
                    fabrics={fabrics}
                    specialsPools={specialsPools}
                    onSetValues={setSetValues}
                  />
                )}
                </Fragment>
              ))}
            </tbody>
          </table>
          </div>
          {(cw.custom || co.custom) && (
            <div className={lineStyles.resetRow}>
              <button type="button" className={lineStyles.resetLink} onClick={() => { cw.reset(); co.reset(); }}>Reset columns</button>
            </div>
          )}

          <div className={styles.addLineRow}>
            <AddLineButton variant="ghost" onClick={addLine} />
          </div>
        </div>
      </section>
      </fieldset>

      {saved && resultOpen && (
        <ActionResultDialog
          title={existing ? `${saved.adjustmentNo} updated` : `${saved.adjustmentNo} saved`}
          body="The stock balance is updated. Open the adjustment, or start the next one."
          primaryLabel={`Open ${saved.adjustmentNo}`}
          onPrimary={openSaved}
          secondaryLabel="New stock adjustment"
          onSecondary={onStartNew}
          onClose={() => setResultOpen(false)}
        />
      )}
    </div>
  );
};
