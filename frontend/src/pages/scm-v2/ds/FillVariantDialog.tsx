import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@2990s/design-system';
import { CenteredModal } from '../../../vendor/scm/components/Modal';
import { LineRackSelect } from '../../../vendor/scm/components/LineRackSelect';
import { NumberInput } from '../../../vendor/scm/components/NumberInput';
import { VariantAxisFields, variantComplete } from '../../../vendor/scm/components/VariantAxisFields';
import fieldStyles from '../SalesOrderDetail.module.css';
import { useVariantAxisData } from '../../../vendor/scm/lib/variant-axis-data';
import { useStockAdjustment, type StockAdjustmentLineInput } from '../../../vendor/scm/lib/stock-queries';
import { useUnansweredKey } from '../../../lib/idempotency';
import { authedFetch } from '../../../vendor/scm/lib/authed-fetch';
import { useDsPrint } from '../../../vendor/scm/lib/ds-print';
import { fmtSen, pieceNumberLabel, type DeadPiece, type DsTag } from '../../../vendor/scm/lib/dead-stock-queries';

/** PURE. The single re-key adjustment (owner 2026-12-16): the pieces leave the blank bucket and come back in the keyed variant at the same cost. */
export function fillVariantLines(p: DeadPiece, v: { qty: number; variants: Record<string, unknown>; rackId: string | null; giveDs: boolean }): StockAdjustmentLineInput[] {
  const itemGroup = (p.category ?? '').toLowerCase();
  return [
    { itemCode: p.itemCode, productName: p.productName ?? undefined, qty: -v.qty, reasonCode: 'COUNT', notes: 'Fill variant: out of the blank variant',
      batchNo: p.batchNo ?? undefined, variantKey: p.variantKey || undefined, rackId: null },
    { itemCode: p.itemCode, productName: p.productName ?? undefined, qty: v.qty, reasonCode: 'COUNT', notes: 'Fill variant: back in under the keyed variant',
      itemGroup, variants: v.variants, batchNo: v.giveDs ? undefined : p.batchNo ?? undefined, unitCostSen: p.unitCostSen ?? undefined, rackId: v.rackId,
      ...(v.giveDs ? { giveDs: true } : {}) },
  ];
}

/** Key the variant of dead pieces in place: one stock adjustment, then the sticker when DS numbers were given. */
export function FillVariantDialog({ piece, onClose }: { piece: DeadPiece; onClose: () => void }) {
  const axis = useVariantAxisData();
  const post = useStockAdjustment();
  const retryKey = useUnansweredKey();
  const dsPrint = useDsPrint();
  const [variants, setVariants] = useState<Record<string, unknown>>({});
  const [qty, setQty] = useState(1);
  const [rackId, setRackId] = useState<string | null>(null);
  const [giveDs, setGiveDs] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ id: string; no: string; ds: string[] } | null>(null);
  const itemGroup = (piece.category ?? '').toLowerCase();
  const ready = variantComplete(itemGroup, variants) && qty >= 1 && qty <= piece.qty;

  const save = async () => {
    setError(null);
    try {
      const body = { warehouseId: piece.warehouseId, notes: `Fill variant of ${piece.itemCode} (${pieceNumberLabel(piece)})`, lines: fillVariantLines(piece, { qty, variants, rackId, giveDs }) };
      const r = await post.mutateAsync({ ...body, idempotencyKey: retryKey.keyFor(body) });
      retryKey.saved();
      setDone({ id: r.id, no: r.adjustmentNo, ds: r.dsNumbers ?? [] });
      if (r.dsNumbers?.length) {
        const tags = await authedFetch<{ tags: DsTag[] }>(`/dead-stock/tags?doc=${encodeURIComponent(r.id)}`).then((x) => x.tags);
        void dsPrint.print(tags);
      }
    } catch (e) {
      retryKey.failed(e);
      setError(e instanceof Error ? e.message : 'The variant was not saved.');
    }
  };

  return (
    <CenteredModal title={`Fill variant: ${piece.itemCode}`} onClose={onClose} width="min(720px, 100%)">
      {done ? (
        <>
          <p style={{ margin: 0 }}>
            Saved as <Link to={`/scm/stock-adjustments/${encodeURIComponent(done.id)}`}><strong>{done.no}</strong></Link>.
            {done.ds.length > 0 && <> DS number{done.ds.length === 1 ? '' : 's'} {done.ds.join(', ')}; the sticker opened to print.</>}
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}><Button variant="primary" size="md" onClick={onClose}>Close</Button></div>
        </>
      ) : (
        <>
          <p style={{ margin: 0, fontSize: 'var(--fs-13)', color: 'var(--fg-muted)' }}>
            {piece.warehouseCode} · {pieceNumberLabel(piece)} · {piece.qty} pcs at {fmtSen(piece.unitCostSen)}. Saves one stock adjustment: the pieces leave the blank variant and come back in the variant you pick, at the same cost.
          </p>
          {axis.maint ? (
            <VariantAxisFields itemGroup={itemGroup} variants={variants} maint={axis.maint} fabrics={axis.fabrics} specialsPools={axis.specialsPools} onChange={setVariants} trailing={null} />
          ) : <p>Loading the variant options...</p>}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 'var(--space-3)', alignItems: 'end' }}>
            <label className={fieldStyles.field}>
              <span className={fieldStyles.fieldLabel}>Pieces to re-key (max {piece.qty})</span>
              <NumberInput className={fieldStyles.fieldInput} value={qty} onValueChange={(n) => setQty(Math.min(piece.qty, Math.max(1, Math.round(n ?? 1))))} sign="unsigned" decimal={false} step={1} min={1} aria-label="Pieces to re-key" />
            </label>
            <label className={fieldStyles.field}>
              <span className={fieldStyles.fieldLabel}>Rack</span>
              <LineRackSelect warehouseId={piece.warehouseId} value={rackId} onChange={setRackId} ariaLabel="Rack" />
            </label>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 'var(--fs-13)' }}>
              <input type="checkbox" checked={giveDs} onChange={(e) => setGiveDs(e.target.checked)} /> Give DS number
            </label>
          </div>
          {error && <p role="alert" style={{ margin: 0, color: 'var(--c-festive-b, #B8331F)', fontSize: 'var(--fs-13)', whiteSpace: 'pre-wrap' }}>{error}</p>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
            <Button variant="ghost" size="md" onClick={onClose}>Cancel</Button>
            <Button variant="primary" size="md" disabled={post.isPending || !axis.maint || !ready} title={ready ? undefined : 'Pick every variant first.'} onClick={() => void save()}>{post.isPending ? 'Saving...' : 'Save variant'}</Button>
          </div>
        </>
      )}
    </CenteredModal>
  );
}
