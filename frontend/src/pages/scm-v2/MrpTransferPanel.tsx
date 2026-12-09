// The Transfer column and the expanded "where the same item sits" panel of the
// MRP page (owner 2026-12-03, Houzs only). Logic lives in mrp-transfer.ts.

import type { ReactNode } from 'react';
import type { SkuTransferSuggestion, SofaTransferSuggestion, TransferSource, TransferStockRow } from '../../vendor/scm/lib/mrp-transfer-queries';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import { maxMove, moveQtyOf, skuCell, sofaAccepted, sofaCell, type TransferAdvice, type TransferPicks } from './mrp-transfer';

const PILL = 'inline-flex items-center rounded-full border px-2 py-px text-[11px] font-semibold';

function StatusPills({ src }: { src: TransferSource }) {
  const rest = src.free - src.dead - src.buffer;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {src.dead > 0 && <span className={`${PILL} border-err/30 bg-err-bg text-err`}>Dead {src.dead}</span>}
      {src.buffer > 0 && <span className={`${PILL} border-warning-text/30 bg-warning-bg text-warning-text`}>Buffer {src.buffer}</span>}
      {rest > 0 && <span className={`${PILL} border-border bg-surface text-ink-secondary`}>Free {rest}</span>}
    </span>
  );
}

const units = (n: number): string => `${n} ${n === 1 ? 'unit' : 'units'}`;

function StockRow({ r }: { r: TransferStockRow }) {
  const rack = r.racks.length > 0 ? `rack ${r.racks.join(', ')}${r.rackGuess ? ' (likely)' : ''}` : 'rack not recorded';
  return (
    <li className="flex flex-wrap gap-x-1.5 text-[12px] text-ink-secondary" data-testid="transfer-stock-row">
      <span className="font-semibold text-ink">{r.label}</span>
      {(r.via ?? []).length > 0 && <span className="text-ink-muted">(via {(r.via ?? []).join(', ')})</span>}
      <span>· {rack}</span>
      <span>· {units(r.onHand)}{r.free < r.onHand ? ` (${r.free} free)` : ''}</span>
      {r.heldFor.length > 0 && <span className="text-warning-text">· held for {r.heldFor.join(', ')}</span>}
    </li>
  );
}

const placeName = (src: TransferSource): string => src.warehouseCode ?? src.warehouseName ?? '—';

function heldElsewhereLine(sources: readonly TransferSource[]): string | null {
  const parts = sources.filter((x) => x.onHand > 0).map((x) =>
    `${placeName(x)} has ${x.onHand}${x.heldFor.length > 0 ? `, held for ${x.heldFor.join(', ')}` : ', needed by its own orders'}`);
  return parts.length > 0 ? `${parts.join('; ')}.` : null;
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

/** The advice chips inside a row (owner 2026-12-08: the Transfer column sat
 *  off screen); a click opens the row's transfer panel. */
export function TransferAdviceChips({ advice, onOpen }: { advice: readonly TransferAdvice[]; onOpen: (suggestionId: string) => void }): ReactNode {
  if (advice.length === 0) return null;
  return (
    <span className="mt-1 flex flex-wrap justify-center gap-1">
      {advice.map((a) => (
        <button
          key={`${a.suggestionId}|${a.text}`}
          type="button"
          data-testid="transfer-advice"
          onClick={(e) => { e.stopPropagation(); onOpen(a.suggestionId); }}
          title="Show where it can come from"
          className={`${PILL} whitespace-normal text-left ${a.picked ? 'border-warning-text/40 bg-warning-bg text-warning-text' : 'border-dashed border-border bg-surface text-ink-secondary'} hover:border-primary hover:text-primary`}
        >
          {a.text}
        </button>
      ))}
    </span>
  );
}

function ShortOrders({ lines }: { lines: Array<{ soDocNo: string; shortageQty: number; deliveryDate: string | null }> }) {
  return (
    <div className="flex flex-wrap gap-1.5 text-[12px]">
      {lines.map((l) => (
        <span key={`${l.soDocNo}|${l.deliveryDate ?? ''}|${l.shortageQty}`} className="rounded-md border border-border bg-surface px-2 py-0.5">
          <b>{l.soDocNo}</b> · {l.shortageQty} · {l.deliveryDate ? `deliver ${fmtDate(l.deliveryDate)}` : 'no date'}
        </span>
      ))}
    </div>
  );
}

const CAPTION = 'text-[11px] font-bold uppercase tracking-wide text-ink-muted';

/** Where the item can come from for one General-tab row. Only locations with
 *  something free are listed (owner 2026-12-07); each says which stock it is
 *  (PO, rack, units) and carries the editable Move qty. */
export function SkuTransferPanel({ s, picks, onMove }: {
  s: SkuTransferSuggestion;
  picks: TransferPicks;
  onMove: (suggestionId: string, fromWarehouseId: string, qty: number) => void;
}) {
  const where = s.toWarehouseCode ?? s.toWarehouseName ?? '';
  const movable = s.sources.filter((src) => src.free > 0);
  const held = movable.length === 0 ? heldElsewhereLine(s.sources) : null;
  return (
    <div className="flex max-w-[640px] flex-col gap-2 py-2" data-testid={`transfer-panel-${s.id}`}>
      <div className="flex flex-col gap-1">
        <span className={CAPTION}>Short in {where}: {units(s.shortage)}{s.variantLabel ? ` · ${s.variantLabel}` : ''}</span>
        <ShortOrders lines={s.lines} />
      </div>
      {movable.length === 0 ? (
        <div className="flex flex-col gap-0.5 text-[12.5px]" data-testid="transfer-none-free">
          <span className="font-semibold text-ink-secondary">No free stock at other locations - this needs a PO.</span>
          {held && <span className="text-[12px] text-ink-muted">{held}</span>}
        </div>
      ) : (
        <>
          <span className={CAPTION}>Can come from</span>
          <ul className="flex flex-col gap-1.5">
            {movable.map((src) => {
              const qty = moveQtyOf(picks, s, src);
              const max = maxMove(s, src);
              const name = placeName(src);
              return (
                <li key={src.warehouseId} className={`rounded-md border border-warning-text/30 px-2.5 py-1.5 ${qty > 0 ? 'bg-warning-bg/40' : 'bg-surface'}`}>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]">
                    <b>{name}</b>
                    {src.kind === 'display' && <span className="text-warning-text">Display · check condition</span>}
                    <span className="text-ink-secondary">
                      {src.onHand} on hand{src.neededThere > 0 ? `, ${src.neededThere} needed there` : ''} · <b className="text-ink">{src.free} free</b>
                    </span>
                    <StatusPills src={src} />
                    <label className="ml-auto inline-flex items-center gap-1.5 text-ink-secondary">
                      Move
                      <input
                        type="number"
                        min={0}
                        max={max}
                        value={qty}
                        onChange={(e) => onMove(s.id, src.warehouseId, Math.max(0, Math.min(max, Math.floor(Number(e.target.value) || 0))))}
                        aria-label={`Move from ${name}`}
                        className="w-14 rounded border border-border px-1.5 py-0.5 text-right"
                      />
                    </label>
                  </div>
                  {src.stock.length > 0 && (
                    <ul className="mt-1 flex flex-col gap-0.5 border-t border-border pt-1">
                      {src.stock.map((r) => <StockRow key={`${r.label}|${r.racks.join(',')}`} r={r} />)}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
          <span className="text-[11.5px] text-ink-muted">Dead stock is picked first, then buffer, then display. Same item and variant only.</span>
        </>
      )}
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
