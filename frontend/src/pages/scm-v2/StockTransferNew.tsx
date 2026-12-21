
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Save, X, Plus, Trash2, AlertTriangle } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { AddLineButton } from '../../vendor/scm/components/AddLineButton';
import { useAddLineHotkey } from '../../vendor/scm/lib/useAddLineHotkey';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { useWarehouses } from '../../vendor/scm/lib/inventory-queries';
import { useInventoryBuckets } from '../../vendor/scm/lib/stock-queries';
import { useIdempotencyKey } from '../../lib/idempotency';
import { useMfgProducts } from '../../vendor/scm/lib/mfg-products-queries';
import { sortByText } from '../../vendor/scm/lib/sort-options';
import { variantKeyLabel } from '../../vendor/scm/lib/variant-key-label';
import { transferBucketOptions } from '../../vendor/scm/lib/transfer-bucket-options';
import { LineRackSelect } from '../../vendor/scm/components/LineRackSelect';
import {
  useCreateStockTransfer,
  type StockTransferItemInput,
} from '../../vendor/scm/lib/stock-queries';
import styles from './SalesOrderDetail.module.css';
import lineStyles from './StockTransferNew.module.css';
import { useColumnWidths, type ColumnWidthSpec } from './finance/useColumnWidths';
import { useColumnOrder, type ColumnOrder } from './useColumnOrder';
import { PageHeader } from '../../components/Layout';
import { NumberInput } from '../../vendor/scm/components/NumberInput';
import { ActionResultDialog } from '../../vendor/scm/components/ActionResultDialog';
import { FreshMount } from '../../lib/freshMount';
import { DateField } from "../../vendor/scm/components/DateField";
import { todayMyt } from '../../vendor/scm/lib/dates';

const ICON = { size: 16, strokeWidth: 1.75 } as const;

type LineDraft = StockTransferItemInput & { _key: string };

const newKey = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const blankLine = (): LineDraft => ({
  _key: newKey(),
  itemCode: '',
  productName: '',
  qty: 1,
  notes: '',
});

const humanizeVariantKey = (k: string): string => variantKeyLabel(k, '(unclassified)');

const UNPICKED = '__UNPICKED__';

const LINE_COLUMNS: ReadonlyArray<{ label: string; right?: boolean }> = [
  { label: 'SKU *' },
  { label: 'Variant bucket *' },
  { label: 'Available', right: true },
  { label: 'Qty *', right: true },
  { label: 'Rack at destination' },
  { label: 'DS no.' },
  { label: 'Remarks' },
  { label: '' },
];

/** Each person's drag is kept in this browser (fin-xfer-cw) until Reset (owner 2026-12-07). */
const LINE_WIDTHS: ColumnWidthSpec = {
  defaults: ['200px', 'minmax(180px,1fr)', '90px', '90px', '170px', '110px', '260px', '40px'],
  min: [120, 160, 60, 60, 100, 90, 120, 40],
  fit: [true, false, false, false, false, false, true, false],
  gap: 0,
  pad: 0,
};

// One transfer line. Owns its OWN inventory-bucket query so each line offers only
// its SKU's real variant buckets (with on-hand qty) at the From warehouse — the
// operator moves the exact bucket, keeping stock + MRP accurate (owner 2026-07-20).
function TransferLineRow({
  line, fromWarehouseId, toWarehouseId, skus, onPickCode, setLine, removeLine, canRemove, co,
}: {
  co: ColumnOrder;
  line: LineDraft;
  fromWarehouseId: string;
  toWarehouseId: string;
  skus: Array<{ id: string | number; code: string; name: string }>;
  onPickCode: (key: string, code: string) => void;
  setLine: (key: string, patch: Partial<LineDraft>) => void;
  removeLine: (key: string) => void;
  canRemove: boolean;
}) {
  const bucketsQ = useInventoryBuckets(line.itemCode || null, fromWarehouseId || null);
  const variantBuckets = useMemo(
    () => transferBucketOptions(bucketsQ.data ?? [], null, line.variantKey),
    [bucketsQ.data, line.variantKey],
  );

  const avail = line.variantKey === undefined || !bucketsQ.data
    ? undefined
    : variantBuckets.find((v) => v.variantKey === line.variantKey)?.qty;
  const isOverdrawn = avail != null && line.qty > avail;
  const ready = Boolean(line.itemCode && fromWarehouseId);

  return (
    <tr data-cw-row="">
      {co.cells([
        <td>
          <input
            type="text"
            list={`xfer-skus-${line._key}`}
            value={line.itemCode}
            onChange={(e) => onPickCode(line._key, e.target.value)}
            placeholder="Type code…"
            className={styles.fieldInput}
            style={{ fontFamily: 'var(--font-mono)' }}
          />
          <datalist id={`xfer-skus-${line._key}`}>
            {sortByText(skus).map((p) => (
              <option key={p.id} value={p.code}>{p.name}</option>
            ))}
          </datalist>
        </td>,
        <td>
          <select
            value={line.variantKey === undefined ? UNPICKED : line.variantKey}
            onChange={(e) => setLine(line._key, {
              variantKey: e.target.value === UNPICKED ? undefined : e.target.value,
            })}
            className={styles.fieldInput}
            disabled={!ready}
            title={line.variantKey === undefined ? undefined : humanizeVariantKey(line.variantKey)}
            style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-12)' }}
          >
            <option value={UNPICKED} disabled>
              {!fromWarehouseId ? 'Pick From warehouse first'
                : !line.itemCode ? 'Pick SKU first'
                : bucketsQ.isLoading ? 'Loading…'
                : variantBuckets.length === 0 ? 'No stock at source'
                : 'Pick variant / bucket…'}
            </option>
            {variantBuckets.map((v) => (
              <option key={v.variantKey || '__plain__'} value={v.variantKey}>
                {humanizeVariantKey(v.variantKey)} — {v.qty.toLocaleString('en-MY')} avail
              </option>
            ))}
          </select>
          {/* The picked bucket in full, wrapped: two buckets often differ only at
              the END of the label ("... special hb fully covered"), which is the
              part a closed select cuts off (owner 2026-10-06). */}
          {line.variantKey !== undefined && (
            <div className={styles.bucketPicked}>{humanizeVariantKey(line.variantKey)}</div>
          )}
        </td>,
        <td className={`${styles.tableRight} ${lineStyles.textCell}`}
            style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-13)' }}>
          {!ready ? <span className={styles.muted}>—</span>
            : bucketsQ.isLoading ? <span className={styles.muted}>…</span>
            : avail == null ? <span className={styles.muted}>—</span>
            : <span style={{ color: avail > 0 ? 'var(--c-ink)' : 'var(--fg-muted)' }}>
                {avail.toLocaleString('en-MY')}
              </span>}
        </td>,
        <td className={styles.tableRight}>
          <NumberInput
            sign="unsigned"
            decimal={false}
            value={line.qty}
            onValueChange={(n) => setLine(line._key, { qty: Math.max(0, n ?? 0) })}
            aria-label={`Qty for ${line.itemCode || 'line'}`}
            className={styles.fieldInput}
            style={{
              textAlign: 'right',
              fontFamily: 'var(--font-mono)',
              color: isOverdrawn ? 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))' : 'var(--c-ink)',
            }}
          />
        </td>,
        <td>
          <LineRackSelect
            warehouseId={toWarehouseId || null}
            value={line.rackId ?? null}
            onChange={(rackId) => setLine(line._key, { rackId })}
            ariaLabel={`Rack at the destination for ${line.itemCode || 'line'}`}
            className={styles.fieldInput}
          />
        </td>,
        <td style={{ textAlign: 'center' }}>
          <input
            type="checkbox"
            checked={line.giveDs === true}
            onChange={(e) => setLine(line._key, { giveDs: e.target.checked })}
            aria-label={`Give DS number for ${line.itemCode || 'line'}`}
            title="Each piece gets its own DS number, assigned automatically when you post"
          />
        </td>,
        <td>
          <input
            type="text"
            value={line.notes ?? ''}
            onChange={(e) => setLine(line._key, { notes: e.target.value })}
            placeholder="(optional) — shown as Description 2"
            className={styles.fieldInput}
          />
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
  );
}

export const StockTransferNew = () => (
  <FreshMount>{(startNew) => <StockTransferForm onStartNew={startNew} />}</FreshMount>
);

const StockTransferForm = ({ onStartNew }: { onStartNew: () => void }) => {
  const navigate = useNavigate();
  const create   = useCreateStockTransfer();
  const idemKey  = useIdempotencyKey();

  const notify = useNotify();
  const [created, setCreated] = useState<{ id: string; transferNo: string; dsNumbers?: string[] } | null>(null);
  const [resultOpen, setResultOpen] = useState(false);

  const [fromWarehouseId, setFromWarehouseId] = useState<string>('');
  const [toWarehouseId,   setToWarehouseId]   = useState<string>('');
  const [transferDate,    setTransferDate]    = useState<string>(todayMyt());
  const [notes,           setNotes]           = useState<string>('');
  const [needsDelivery, setNeedsDelivery] = useState<boolean | null>(null);

  const [lines, setLines] = useState<LineDraft[]>([blankLine()]);

  const warehouses = useWarehouses();
  const allSkus    = useMfgProducts();
  const cw         = useColumnWidths('xfer', LINE_WIDTHS);
  const co         = useColumnOrder('xfer', LINE_COLUMNS.length, 1, 1);

  const skuByCode = useMemo(
    () => new Map((allSkus.data ?? []).map((p) => [p.code, p])),
    [allSkus.data],
  );

  const setLine = (key: string, patch: Partial<LineDraft>) => {
    setLines((cur) => cur.map((l) => (l._key === key ? { ...l, ...patch } : l)));
  };

  const onPickCode = (key: string, code: string) => {
    const sku = skuByCode.get(code);
    setLine(key, {
      itemCode: code,
      productName: sku?.name ?? '',
      variantKey: undefined,
    });
  };

  const addLine    = () => setLines((cur) => [...cur, blankLine()]);
  useAddLineHotkey(addLine, created == null);
  const removeLine = (key: string) =>
    setLines((cur) => (cur.length <= 1 ? cur : cur.filter((l) => l._key !== key)));

  const validLines = lines.filter((l) => l.itemCode.trim() && l.qty > 0 && l.variantKey !== undefined);
  const needsBucket = lines.some((l) => l.itemCode.trim() && l.qty > 0 && l.variantKey === undefined);
  const allDs = validLines.length > 0 && validLines.every((l) => l.giveDs === true);
  const sameWarehouse = Boolean(
    fromWarehouseId && toWarehouseId && fromWarehouseId === toWarehouseId && !allDs,
  );

  const canSave = Boolean(
    fromWarehouseId &&
    toWarehouseId &&
    !sameWarehouse &&
    transferDate &&
    needsDelivery !== null &&
    validLines.length > 0 &&
    !needsBucket,
  );

  const onSave = async () => {
    if (!canSave) {
      notify({
        title: needsBucket
          ? 'Pick the variant bucket for every line — that is the exact stock the transfer moves.'
          : needsDelivery === null
            ? 'Choose whether this transfer needs a lorry.'
            : 'Pick From + To warehouses (they must differ unless every line gets a DS number), date, and at least one valid line.',
        tone: 'error',
      });
      return;
    }

    if (needsDelivery === null) return;
    create.mutate(
      {
        idempotencyKey: idemKey,
        needsDelivery,
        fromWarehouseId,
        toWarehouseId,
        transferDate,
        notes: notes.trim() || undefined,
        items: validLines.map(({ _key: _ignored, ...rest }) => ({
          ...rest,
          productName: rest.productName?.trim() || undefined,
          notes:       rest.notes?.trim()       || undefined,
        })),
      },
      {
        onSuccess: (res) => { setCreated(res); setResultOpen(true); },
        onError:   (err) => notify({ title: 'Save failed', body: err instanceof Error ? err.message : 'Something went wrong.', tone: 'error' }),
      },
    );
  };

  return (
    <div className="space-y-4">
      <PageHeader back
        eyebrow="Warehouse"
        title="New Stock Transfer"
        actions={
          created ? (
            <div className={styles.actions}>
              <Button variant="ghost" size="md" onClick={onStartNew}>
                <Plus {...ICON} /> New stock transfer
              </Button>
              <Button variant="primary" size="md" onClick={() => navigate(`/scm/stock-transfers/${created.id}`)}>
                Open {created.transferNo}
              </Button>
            </div>
          ) : (
            <div className={styles.actions}>
              <Button variant="ghost" size="md" onClick={() => navigate('/scm/stock-transfers')}>
                <X {...ICON} /> Cancel
              </Button>
              <Button variant="primary" size="md" onClick={onSave} disabled={create.isPending}>
                <Save {...ICON} />
                {create.isPending ? 'Posting…' : 'Post Transfer'}
              </Button>
            </div>
          )
        }
      />

      <fieldset disabled={created != null} className="space-y-4" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>

      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2 className={styles.cardTitle}>Transfer</h2>
        </div>
        <div className={styles.cardBody}>
          <div className={`${styles.formGrid4} ${lineStyles.headerGrid}`}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>From Warehouse *</span>
              <select
                value={fromWarehouseId}
                onChange={(e) => { setFromWarehouseId(e.target.value); setLines((ls) => ls.map((l) => ({ ...l, variantKey: undefined }))); }}
                className={styles.fieldSelect}
              >
                <option value="">— Pick source —</option>
                {sortByText(warehouses.data ?? []).map((w) => (
                  <option key={w.id} value={w.id}>{w.code}</option>
                ))}
              </select>
            </label>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>
                <ArrowRight size={11} strokeWidth={1.75} className={lineStyles.inlineIcon} />
                To Warehouse *
              </span>
              <select
                value={toWarehouseId}
                onChange={(e) => { setToWarehouseId(e.target.value); setLines((ls) => ls.map((l) => ({ ...l, rackId: null }))); }}
                className={styles.fieldSelect}
              >
                <option value="">— Pick destination —</option>
                {sortByText(warehouses.data ?? []).map((w) => (
                  <option key={w.id} value={w.id} disabled={w.id === fromWarehouseId && !allDs}>
                    {w.code}{w.id === fromWarehouseId ? ' (source)' : ''}
                  </option>
                ))}
              </select>
            </label>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>Transfer Date *</span>
              <DateField fullWidth value={transferDate} onChange={(iso) => setTransferDate(iso)} className={styles.fieldInput}/>
            </label>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>Needs lorry *</span>
              <select
                aria-label="Needs lorry"
                value={needsDelivery === null ? '' : needsDelivery ? 'yes' : 'no'}
                onChange={(e) => setNeedsDelivery(e.target.value === '' ? null : e.target.value === 'yes')}
                className={styles.fieldInput}
              >
                <option value="">Choose...</option>
                <option value="yes">Yes - Logistic arranges a lorry</option>
                <option value="no">No - no lorry needed</option>
              </select>
            </label>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>Notes</span>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="(optional)"
                className={styles.fieldInput}
              />
            </label>
          </div>

          {sameWarehouse && (
            <div style={{
              marginTop: 'var(--space-3)',
              padding: 'var(--space-3) var(--space-4)',
              background: 'rgba(184, 51, 31, 0.08)',
              border: '1px solid var(--c-festive-b, #B8331F)',
              borderRadius: 'var(--radius-md)',
              fontSize: 'var(--fs-13)',
              color: 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))',
              display: 'flex', alignItems: 'center', gap: 'var(--space-2)',
            }}>
              <AlertTriangle size={16} strokeWidth={1.75} />
              <span>Source and destination warehouses must be different, unless every line gets a DS number.</span>
            </div>
          )}
        </div>
      </section>

      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2 className={styles.cardTitle}>Items</h2>
          <AddLineButton variant="ghost" onClick={addLine} />
        </div>
        <div className={styles.cardBody}>
          <div className={lineStyles.scroll}>
          <table
            className={`${styles.table} ${styles.tableOwnWidths} ${lineStyles.lines} ${lineStyles.aligned}`}
            data-cw-root="xfer"
            aria-label="Transfer lines"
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
              {lines.map((ln) => (
                <TransferLineRow
                  key={ln._key}
                  line={ln}
                  fromWarehouseId={fromWarehouseId}
                  toWarehouseId={toWarehouseId}
                  skus={allSkus.data ?? []}
                  onPickCode={onPickCode}
                  setLine={setLine}
                  removeLine={removeLine}
                  canRemove={lines.length > 1}
                  co={co}
                />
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

          {needsBucket && (
            <div style={{
              marginTop: 'var(--space-3)',
              padding: 'var(--space-3) var(--space-4)',
              background: 'rgba(184, 51, 31, 0.08)',
              border: '1px solid var(--c-festive-b, #B8331F)',
              borderRadius: 'var(--radius-md)',
              fontSize: 'var(--fs-13)',
              color: 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))',
              display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)',
            }}>
              <AlertTriangle size={16} strokeWidth={1.75} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>
                <strong>Pick the variant bucket on every line.</strong>
                {' '}That is the exact stock (fabric / height / special) the transfer moves —
                a transfer with no bucket would desync stock and MRP.
              </span>
            </div>
          )}
        </div>
      </section>
      </fieldset>

      {created && resultOpen && (
        <ActionResultDialog
          title={`Stock transfer ${created.transferNo} posted`}
          body={created.dsNumbers?.length
            ? `The stock has moved. DS numbers given: ${created.dsNumbers.join(', ')}. Open the transfer to print the stickers.`
            : 'The stock has moved. Open the transfer, or start the next one.'}
          primaryLabel="Open transfer"
          onPrimary={() => navigate(`/scm/stock-transfers/${created.id}`)}
          secondaryLabel="New stock transfer"
          onSecondary={onStartNew}
          onClose={() => setResultOpen(false)}
        />
      )}
    </div>
  );
};
