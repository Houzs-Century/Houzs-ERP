// Approve MRP transfer suggestions (owner 2026-12-03, Houzs only): the picked
// moves grouped by route; "Approve and create N transfers" posts them through
// the same stock-transfer create path a manual transfer uses (POSTED at once).
// Every line has a tick and a Qty, every route a tick (owner 2026-12-08); they
// write the page's picks, so the table and the dialog never disagree.

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../../components/Button';
import { DateField } from '../../vendor/scm/components/DateField';
import { useApproveMrpTransfers, type ApproveTransfersResult, type TransferSuggestions } from '../../vendor/scm/lib/mrp-transfer-queries';
import { approveBody, clampQty, pickedQtyByKey, qtyCap, routesOf, transferSummary, type RouteLine, type TransferPicks, type TransferRoute } from './mrp-transfer';
import styles from './Mrp.module.css';

const todayMyt = (): string => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

const lineId = (l: RouteLine): string => `${l.pickKey}|${l.itemCode}`;

export function MrpTransferDialog({ data, picks, proceedBefore, proceedAfter, onMove, onSofaOn, onClose, onDone }: {
  data: TransferSuggestions | undefined;
  picks: TransferPicks;
  proceedBefore: number;
  proceedAfter: number;
  onMove: (suggestionId: string, fromWarehouseId: string, qty: number) => void;
  onSofaOn: (suggestionId: string, on: boolean) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const navigate = useNavigate();
  const approve = useApproveMrpTransfers();
  const [shown] = useState<TransferRoute[]>(() => routesOf(data, picks));
  const routes = routesOf(data, picks);
  const live = pickedQtyByKey(routes);
  const allLines = shown.flatMap((r) => r.lines);
  const [blank, setBlank] = useState<string | null>(null);
  const isOn = (l: RouteLine): boolean => (live.get(l.pickKey) ?? 0) > 0;
  const setOn = (l: RouteLine, on: boolean) => {
    if (l.pick.kind === 'sofa') onSofaOn(l.pick.suggestionId, on);
    else onMove(l.pick.suggestionId, l.pick.fromWarehouseId, on ? qtyCap(l) : 0);
  };
  const setMany = (lines: readonly RouteLine[], on: boolean) => {
    const seen = new Set<string>();
    for (const l of lines) {
      if (seen.has(l.pickKey)) continue;
      seen.add(l.pickKey);
      setOn(l, on);
    }
  };
  const sum = transferSummary(data, picks);
  const toCodes = [...new Set(shown.map((r) => r.toLabel))];
  const [notes, setNotes] = useState(`MRP shortage ${toCodes.join(', ')}`);
  const [date, setDate] = useState(todayMyt());
  const [result, setResult] = useState<ApproveTransfersResult | null>(null);
  const deadUsed = routes.flatMap((r) => r.lines).reduce((n, l) => n + Number(/Dead (\d+)/.exec(l.taken)?.[1] ?? 0), 0);
  const labelOf = (id: string): string => shown.find((r) => r.fromWarehouseId === id)?.fromLabel
    ?? shown.find((r) => r.toWarehouseId === id)?.toLabel ?? id;

  if (result) {
    return (
      <div className={styles.dialogBackdrop} onClick={onClose}>
        <div className={styles.dialog} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Stock transfers created">
          <h2 className={styles.dialogTitle}>
            {result.created.length} stock {result.created.length === 1 ? 'transfer' : 'transfers'} created
            {result.failed.length > 0 ? `, ${result.failed.length} not created` : ''}
          </h2>
          <div className="flex flex-col gap-2">
            {result.created.map((t) => (
              <div key={t.id} className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-[13px]">
                <span><b>{t.transferNo}</b> · {labelOf(t.fromWarehouseId)} to {labelOf(t.toWarehouseId)} · {t.units} units</span>
                <span className="rounded-full border border-synced/30 bg-synced-bg px-2 text-[11px] font-semibold text-synced">POSTED</span>
              </div>
            ))}
            {result.failed.map((f) => (
              <div key={`${f.fromWarehouseId}|${f.toWarehouseId}`} className="rounded-md border border-err/30 bg-err-bg px-3 py-2 text-[13px] text-err">
                {labelOf(f.fromWarehouseId)} to {labelOf(f.toWarehouseId)} was not created: {f.error}
              </div>
            ))}
            <span className="text-[12px] text-ink-muted">Wrong? Cancel a transfer from Stock Transfers and the units go back where they came from.</span>
          </div>
          <div className={styles.dialogActions}>
            <Button type="button" variant="secondary" onClick={() => navigate('/scm/stock-transfers')}>Open Stock Transfers</Button>
            <Button type="button" variant="primary" onClick={onClose}>Back to MRP</Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.dialogBackdrop} onClick={onClose}>
      <div className={`${styles.dialog} ${styles.dialogWide}`} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Approve stock transfers">
        <h2 className={styles.dialogTitle}>Approve {routes.length} stock {routes.length === 1 ? 'transfer' : 'transfers'}</h2>
        <p className={styles.dialogBody}>One transfer per route. Untick a line and its units go back to Proceed PO; a Qty can be lowered to 1. A sofa set moves whole or not at all.</p>
        <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="text-ink-muted">{allLines.filter(isOn).length} of {allLines.length} lines ticked</span>
          <Button type="button" variant="secondary" onClick={() => setMany(allLines, true)}>Select all</Button>
          <Button type="button" variant="secondary" onClick={() => setMany(allLines, false)}>Clear</Button>
        </div>
        <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto">
          {shown.map((r) => {
            const on = r.lines.filter(isOn).length;
            const name = `${r.fromLabel} to ${r.toLabel}`;
            const liveRoute = routes.find((x) => x.fromWarehouseId === r.fromWarehouseId && x.toWarehouseId === r.toWarehouseId);
            return (
              <div key={`${r.fromWarehouseId}|${r.toWarehouseId}`} className={`shrink-0 overflow-hidden rounded-md border border-border ${on === 0 ? 'opacity-60' : ''}`}>
                <div className="flex flex-wrap items-center justify-between gap-2 bg-surface-2 px-3 py-2 text-[13px]">
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={on === r.lines.length}
                      ref={(el) => { if (el) el.indeterminate = on > 0 && on < r.lines.length; }}
                      onChange={(e) => setMany(r.lines, e.target.checked)}
                      aria-label={`Tick every line ${name}`}
                    />
                    <span><b>{r.fromLabel}</b> <span className="text-ink-muted">to</span> <b>{r.toLabel}</b></span>
                  </label>
                  <span className="text-ink-muted">{on} of {r.lines.length} {r.lines.length === 1 ? 'line' : 'lines'} · {liveRoute?.units ?? 0} units</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-[12.5px]">
                    <thead><tr className="text-left text-ink-muted"><th className="w-8 px-3 py-1.5" aria-label="Create" /><th className="px-3 py-1.5 font-semibold">Item</th><th className="hidden px-3 py-1.5 font-semibold sm:table-cell">For orders</th><th className="hidden px-3 py-1.5 font-semibold sm:table-cell">Stock taken</th><th className="px-3 py-1.5 text-right font-semibold">Qty</th></tr></thead>
                    <tbody>
                      {r.lines.map((l) => {
                        const ticked = isOn(l);
                        const what = `${l.itemCode} ${name}`;
                        return (
                          <tr key={lineId(l)} className={`border-t border-border ${ticked ? '' : 'text-ink-muted line-through'}`}>
                            <td className="px-3 py-1.5">
                              <input type="checkbox" checked={ticked} onChange={(e) => setOn(l, e.target.checked)} aria-label={`Create ${what}`} />
                            </td>
                            <td className="px-3 py-1.5 font-semibold">{l.itemCode}{l.label ? <span className="ml-1 font-normal text-ink-muted">{l.label}</span> : null}{l.pick.kind === 'sofa' ? <span className="ml-1 font-normal text-ink-muted">(whole set)</span> : null}<div data-testid="line-facts-narrow" className="font-normal text-ink-muted sm:hidden">{l.soDocNos.join(', ')} · {l.taken}{l.checkCondition ? ' · display, check condition' : ''}</div></td>
                            <td className="hidden px-3 py-1.5 sm:table-cell">{l.soDocNos.join(', ')}</td>
                            <td className="hidden px-3 py-1.5 sm:table-cell">{l.taken}{l.checkCondition ? <span className="text-warning-text"> · display, check condition</span> : null}</td>
                            <td className="px-3 py-1.5 text-right font-bold">
                              {l.pick.kind === 'sku' ? (
                                <input
                                  type="number"
                                  min={1}
                                  max={qtyCap(l)}
                                  disabled={!ticked}
                                  value={!ticked ? qtyCap(l) : blank === l.pickKey ? '' : (live.get(l.pickKey) ?? 0)}
                                  onChange={(e) => {
                                    const typed = e.target.value.trim();
                                    setBlank(typed === '' ? l.pickKey : null);
                                    if (l.pick.kind === 'sku' && typed !== '') onMove(l.pick.suggestionId, l.pick.fromWarehouseId, clampQty(typed, qtyCap(l)));
                                  }}
                                  onBlur={() => setBlank(null)}
                                  aria-label={`Qty ${what}`}
                                  className="w-16 rounded border border-border px-1.5 py-0.5 text-right disabled:opacity-50"
                                />
                              ) : (ticked ? l.qty : 0)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-md border border-border p-3"><div className="text-[12px] text-ink-muted">Short units covered</div><div className="text-[18px] font-extrabold">{sum.moved} of {sum.short}</div></div>
          <div className="rounded-md border border-border p-3"><div className="text-[12px] text-ink-muted">Dead stock used</div><div className="text-[18px] font-extrabold">{deadUsed} units</div></div>
          <div className="rounded-md border border-border p-3"><div className="text-[12px] text-ink-muted">Proceed PO (this tab)</div><div className="text-[18px] font-extrabold text-synced">{proceedBefore} to {proceedAfter} lines</div></div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className={styles.dialogField}>
            <span className={styles.filterLabel}>Transfer date</span>
            <DateField fullWidth value={date} onChange={setDate} aria-label="Transfer date" />
          </label>
          <label className={styles.dialogField}>
            <span className={styles.filterLabel}>Notes (the SO numbers are added)</span>
            <input className={styles.filterSelect} value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Transfer notes" maxLength={200} />
          </label>
        </div>
        <p className="text-[12px] text-ink-muted">The moved units are bound to orders by the normal stock allocator when the transfer posts, earliest delivery first.</p>
        <div className={styles.dialogActions}>
          <Button type="button" variant="secondary" onClick={onClose}>Back to MRP</Button>
          <Button
            type="button"
            variant="primary"
            disabled={approve.isPending || routes.length === 0}
            onClick={() => approve.mutate(approveBody(data, picks, notes, date), {
              onSuccess: (res) => { setResult(res); onDone(); },
              onError: () => { onDone(); },
            })}
          >
            {approve.isPending ? 'Creating…' : `Approve and create ${routes.length} ${routes.length === 1 ? 'transfer' : 'transfers'}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
