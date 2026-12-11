// The Transfer column and the expanded "where the same item sits" panel of the
// MRP page (owner 2026-12-03, Houzs only). Logic lives in mrp-transfer.ts.

import type { ReactNode } from 'react';
import type { SkuTransferSuggestion, SofaTransferSuggestion, TransferSource, TransferStockRow } from '../../vendor/scm/lib/mrp-transfer-queries';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import { Link } from 'react-router-dom';
import { Button } from '../../components/Button';
import { daysUntil } from '../../vendor/shared/lorry-compliance';
import { maxMove, moveQtyOf, movedOf, skuCell, sofaAccepted, sofaCell, tickQtyOf, transferResultText, type TransferAdvice, type TransferPicks } from './mrp-transfer';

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

function WhoIsWaiting({ s, today }: { s: SkuTransferSuggestion; today: string }) {
  const where = s.toWarehouseCode ?? s.toWarehouseName ?? '';
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <span className={CAPTION}>Who is waiting</span>
      {s.lines.map((l) => {
        const days = daysUntil(l.deliveryDate, today);
        return (
          <div key={`${l.soItemId}|${l.soDocNo}`} className="flex flex-col gap-1 rounded-lg border border-border bg-surface px-3 py-2.5" data-testid="transfer-waiting">
            <div className="flex items-baseline justify-between gap-2">
              <Link to={`/scm/sales-orders/${encodeURIComponent(l.soDocNo)}`} className="font-mono text-[13px] font-semibold text-primary hover:underline" onClick={(e) => e.stopPropagation()}>{l.soDocNo}</Link>
              <span className="text-[12.5px] font-semibold">{units(l.shortageQty)}</span>
            </div>
            <span className="text-[12.5px] text-ink-secondary">{l.deliveryDate ? `Deliver ${fmtDate(l.deliveryDate)}` : 'No delivery date'}{where ? ` · from ${where}` : ''}</span>
            {days !== null && <span className="text-[11.5px] text-ink-muted">{days < 0 ? `${-days} days overdue` : days === 0 ? 'Delivery today' : `${days} ${days === 1 ? 'day' : 'days'} to delivery`}</span>}
          </div>
        );
      })}
    </div>
  );
}

function SourceRow({ s, src, picks, onMove }: { s: SkuTransferSuggestion; src: TransferSource; picks: TransferPicks; onMove: (suggestionId: string, fromWarehouseId: string, qty: number) => void }) {
  const qty = moveQtyOf(picks, s, src);
  const max = maxMove(s, src);
  const name = placeName(src);
  const on = qty > 0;
  return (
    <li className={`grid grid-cols-[20px_minmax(0,1fr)] items-start gap-x-3 gap-y-1.5 rounded-lg px-3 py-2.5 sm:grid-cols-[20px_minmax(0,1fr)_auto] sm:items-center ${on ? 'border-2 border-primary bg-primary/5' : 'border border-border bg-surface text-ink-secondary'}`} data-testid="transfer-source">
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => onMove(s.id, src.warehouseId, e.target.checked ? tickQtyOf(picks, s, src) : 0)}
        aria-label={`Take from ${name}`}
        className="mt-0.5 h-4 w-4 accent-primary sm:mt-0"
      />
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <b className="text-ink">{name}</b>
          {src.kind === 'display' && <span className={`${PILL} border-border bg-surface text-ink-secondary`}>Display · check condition</span>}
          <StatusPills src={src} />
        </div>
        <span className="text-[12.5px] text-ink-secondary">{src.free} free of {src.onHand} on hand{src.neededThere > 0 ? `, ${src.neededThere} needed there` : ''}</span>
        {src.stock.length > 0 && (
          <ul className="flex flex-col gap-0.5">
            {src.stock.map((r) => <StockRow key={`${r.label}|${r.racks.join(',')}`} r={r} />)}
          </ul>
        )}
      </div>
      <div className="col-start-2 sm:col-start-auto">
        {on ? (
          <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-secondary">
            Move
            <input
              type="number"
              min={0}
              max={max}
              value={qty}
              onChange={(e) => onMove(s.id, src.warehouseId, Math.max(0, Math.min(max, Math.floor(Number(e.target.value) || 0))))}
              aria-label={`Move from ${name}`}
              className="h-9 w-14 rounded-md border border-border px-1.5 text-center text-[13px]"
            />
          </label>
        ) : <span className="text-[12px] text-ink-muted">Not picked</span>}
      </div>
    </li>
  );
}

const CAPTION = 'text-[11px] font-bold uppercase tracking-wide text-ink-muted';

/** One General-tab row's shortage: who is waiting on the left, where it can come
 *  from on the right (a tick and a Move qty per location with something free),
 *  and one sentence saying what will happen (owner design 2026-12-10). */
export function SkuTransferPanel({ s, picks, today, onMove, onKeep, onOrderPo }: {
  s: SkuTransferSuggestion;
  picks: TransferPicks;
  today: string;
  onMove: (suggestionId: string, fromWarehouseId: string, qty: number) => void;
  onKeep: () => void;
  onOrderPo: (s: SkuTransferSuggestion) => void;
}) {
  const movable = s.sources.filter((src) => src.free > 0);
  const held = movable.length === 0 ? heldElsewhereLine(s.sources) : null;
  const moved = movedOf(picks, s);
  return (
    <div className="flex max-w-[1100px] flex-col overflow-hidden rounded-lg border border-border bg-surface" data-testid={`transfer-panel-${s.id}`}>
      <div className="grid grid-cols-1 gap-3 px-3 py-4 md:grid-cols-[minmax(0,1fr)_48px_minmax(0,1.4fr)] md:gap-0 md:px-4">
        <WhoIsWaiting s={s} today={today} />
        <div className="flex items-center justify-center" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="rotate-90 text-primary md:rotate-0"><path d="M19 12H5" /><path d="M11 18l-6-6 6-6" /></svg>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <span className={CAPTION}>Can come from</span>
          {movable.length === 0 ? (
            <div className="flex flex-col gap-0.5 text-[12.5px]" data-testid="transfer-none-free">
              <span className="font-semibold text-ink-secondary">No free stock at other locations - this needs a PO.</span>
              {held && <span className="text-[12px] text-ink-muted">{held}</span>}
            </div>
          ) : (
            <>
              <ul className="flex flex-col gap-2">
                {movable.map((src) => <SourceRow key={src.warehouseId} s={s} src={src} picks={picks} onMove={onMove} />)}
              </ul>
              <span className="text-[11.5px] text-ink-muted">Order of choice: dead stock first, then buffer, then display. Same item and variant only.</span>
            </>
          )}
        </div>
      </div>
      {movable.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-border bg-surface-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between md:px-4">
          <span className="text-[13px]" data-testid="transfer-result"><b>Result:</b> {transferResultText(s, picks)}</span>
          <span className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={moved === 0} onClick={() => onOrderPo(s)}>Order a PO instead</Button>
            <Button type="button" variant="primary" disabled={moved === 0} onClick={onKeep}>Keep this transfer</Button>
          </span>
        </div>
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
