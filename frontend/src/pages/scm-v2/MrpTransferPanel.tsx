// The Transfer column and the expanded "where the same item sits" panel of the
// MRP page (owner 2026-12-03, Houzs only). Logic lives in mrp-transfer.ts.

import type { ReactNode } from 'react';
import type { SkuTransferSuggestion, SofaTransferSuggestion, TransferSource } from '../../vendor/scm/lib/mrp-transfer-queries';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import { maxMove, moveQtyOf, skuCell, sofaAccepted, sofaCell, type TransferPicks } from './mrp-transfer';

const PILL = 'inline-flex items-center rounded-full border px-2 py-px text-[11px] font-semibold';

function StatusPills({ src }: { src: TransferSource }) {
  if (src.free <= 0) return <span className="text-ink-muted">All needed</span>;
  const rest = src.free - src.dead - src.buffer;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {src.dead > 0 && <span className={`${PILL} border-err/30 bg-err-bg text-err`}>Dead {src.dead}</span>}
      {src.buffer > 0 && <span className={`${PILL} border-warning-text/30 bg-warning-bg text-warning-text`}>Buffer {src.buffer}</span>}
      {rest > 0 && <span className={`${PILL} border-border bg-surface text-ink-secondary`}>Free {rest}</span>}
    </span>
  );
}

/** The Transfer cell of a row: one or more suggestions folded into its lines. */
export function TransferCell({ skus, sofa, picks }: { skus: SkuTransferSuggestion[]; sofa: SofaTransferSuggestion[]; picks: TransferPicks }): ReactNode {
  const cells = [...skus.map((s) => skuCell(s, picks)), ...sofa.map((s) => sofaCell(s, picks))];
  if (cells.length === 0) return null;
  const from = cells.flatMap((c) => c.from);
  const covers = cells.every((c) => c.covers === 'all') ? 'all' : cells.some((c) => c.covers !== 'none') ? 'partial' : 'none';
  const verdict = cells.length === 1 ? cells[0]!.verdict
    : covers === 'all' ? 'Covers all · no PO' : covers === 'partial' ? 'Partial · rest on PO' : cells[0]!.verdict;
  return (
    <span className="flex flex-col items-start gap-0.5 text-left" data-testid="transfer-cell">
      {from.map((f) => <span key={f} className="font-semibold text-warning-text">{f}</span>)}
      <span className={`text-[12px] font-semibold ${covers === 'all' ? 'text-synced' : covers === 'partial' ? 'text-warning-text' : 'text-ink-muted'}`}>{verdict}</span>
    </span>
  );
}

function ShortOrders({ lines }: { lines: Array<{ soDocNo: string; shortageQty: number; deliveryDate: string | null }> }) {
  return (
    <div className="flex flex-wrap gap-2 text-[12.5px]">
      {lines.map((l) => (
        <span key={`${l.soDocNo}|${l.deliveryDate ?? ''}|${l.shortageQty}`} className="rounded-md border border-border bg-surface px-2.5 py-1">
          <b>{l.soDocNo}</b> · {l.shortageQty} · {l.deliveryDate ? `deliver ${fmtDate(l.deliveryDate)}` : 'no date'}
        </span>
      ))}
    </div>
  );
}

const CAPTION = 'text-[11px] font-bold uppercase tracking-wide text-ink-muted';

/** Sources of one General-tab row with an editable Move qty. */
export function SkuTransferPanel({ s, picks, onMove }: {
  s: SkuTransferSuggestion;
  picks: TransferPicks;
  onMove: (suggestionId: string, fromWarehouseId: string, qty: number) => void;
}) {
  const where = s.toWarehouseCode ?? s.toWarehouseName ?? '';
  return (
    <div className="flex flex-col gap-3 py-2" data-testid={`transfer-panel-${s.id}`}>
      <div className="flex flex-col gap-1.5">
        <span className={CAPTION}>Short orders in {where} ({s.shortage} {s.shortage === 1 ? 'unit' : 'units'}){s.variantLabel ? ` · ${s.variantLabel}` : ''}</span>
        <ShortOrders lines={s.lines} />
      </div>
      <div className="flex flex-col gap-1.5">
        <span className={CAPTION}>Where the same item sits</span>
        <div className="max-w-[1000px] overflow-x-auto rounded-md border border-warning-text/30 bg-surface">
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              <tr className="bg-warning-bg text-left text-warning-text">
                <th className="px-2.5 py-2 font-bold">Location</th>
                <th className="px-2.5 py-2 font-bold">Type</th>
                <th className="px-2.5 py-2 text-right font-bold">On hand</th>
                <th className="px-2.5 py-2 text-right font-bold">Needed there</th>
                <th className="px-2.5 py-2 text-right font-bold">Free to move</th>
                <th className="px-2.5 py-2 font-bold">Status</th>
                <th className="px-2.5 py-2 text-right font-bold">Move</th>
              </tr>
            </thead>
            <tbody>
              {s.sources.map((src) => {
                const qty = moveQtyOf(picks, s, src);
                const max = maxMove(s, src);
                const name = src.warehouseCode ?? src.warehouseName ?? '—';
                return (
                  <tr key={src.warehouseId} className={`border-t border-border ${qty > 0 ? 'bg-warning-bg/40' : ''}`}>
                    <td className="px-2.5 py-2 font-semibold">{name}{src.warehouseName && src.warehouseName !== name ? <span className="ml-1 font-normal text-ink-muted">{src.warehouseName}</span> : null}</td>
                    <td className="px-2.5 py-2">{src.kind === 'display' ? <>Display <span className="text-warning-text">· check condition</span></> : 'Warehouse'}</td>
                    <td className="px-2.5 py-2 text-right">{src.onHand}</td>
                    <td className="px-2.5 py-2 text-right">{src.neededThere}</td>
                    <td className="px-2.5 py-2 text-right font-semibold">{src.free}</td>
                    <td className="px-2.5 py-2"><StatusPills src={src} /></td>
                    <td className="px-2.5 py-2 text-right">
                      {max > 0 ? (
                        <input
                          type="number"
                          min={0}
                          max={max}
                          value={qty}
                          onChange={(e) => onMove(s.id, src.warehouseId, Math.max(0, Math.min(max, Math.floor(Number(e.target.value) || 0))))}
                          aria-label={`Move from ${name}`}
                          className="w-16 rounded border border-border px-1.5 py-1 text-right"
                        />
                      ) : <span className="text-ink-muted">-</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <span className="text-[12px] text-ink-muted">
          Picked for you: dead stock first, then buffer, then display. Same item code and same variant only. Change the qty per location before approving.
        </span>
      </div>
    </div>
  );
}

/** One sofa set: whole set from one batch, or why not. */
export function SofaTransferPanel({ s, picks, onToggle }: {
  s: SofaTransferSuggestion;
  picks: TransferPicks;
  onToggle: (suggestionId: string, on: boolean) => void;
}) {
  const on = sofaAccepted(picks, s);
  return (
    <div className="flex flex-col gap-2 py-2" data-testid={`transfer-panel-${s.id}`}>
      <span className={CAPTION}>Sofa set {s.soDocNo} · {s.shortage} short {s.shortage === 1 ? 'module' : 'modules'}{s.anchorBatch ? ` · stands on batch ${s.anchorBatch}` : ''}</span>
      {!s.ok ? (
        <span className="text-[12.5px] text-ink-muted">{s.reason}. A sofa set moves only from one batch, never a part set.</span>
      ) : (
        <>
          <label className="inline-flex items-center gap-2 text-[13px] font-semibold">
            <input type="checkbox" checked={on} onChange={(e) => onToggle(s.id, e.target.checked)} />
            Move the set from batch {s.batchNo}
          </label>
          <table className="max-w-[760px] border-collapse text-[12.5px]">
            <thead><tr className="text-left text-ink-muted"><th className="px-2 py-1">Module</th><th className="px-2 py-1">From</th><th className="px-2 py-1 text-right">Qty</th></tr></thead>
            <tbody>
              {s.modules.flatMap((m) => m.moves.map((mv) => (
                <tr key={`${m.soItemId}|${mv.fromWarehouseId}`} className="border-t border-border">
                  <td className="px-2 py-1 font-semibold">{m.itemCode}</td>
                  <td className="px-2 py-1">{mv.fromWarehouseCode ?? '—'}{mv.fromKind === 'display' ? <span className="text-warning-text"> · display, check condition</span> : null}</td>
                  <td className="px-2 py-1 text-right">{mv.qty}</td>
                </tr>
              )))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
