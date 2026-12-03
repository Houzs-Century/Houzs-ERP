import { Button } from '../../components/Button';
import type { TickedLine } from './mrp-ticked-lines';
import styles from './Mrp.module.css';

/** Lists every ticked MRP line, marks the ones the current filter hides, and
 *  lets the purchaser untick any of them (owner 2026-12-03). */
export function MrpTickedLinesDialog({ lines, onUntick, onClearAll, onShowHidden, onClose }: {
  lines: readonly TickedLine[];
  onUntick: (soItemId: string) => void;
  onClearAll: () => void;
  onShowHidden: () => void;
  onClose: () => void;
}) {
  const hidden = lines.filter((l) => !l.shown).length;
  const sent = lines.filter((l) => l.sent).length;
  const sentHidden = lines.filter((l) => l.sent && !l.shown).length;
  const notSent = lines.length - sent;
  const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
  return (
    <div className={styles.dialogBackdrop} onClick={onClose}>
      <div className={styles.dialog} style={{ width: 'min(680px, 94vw)', maxWidth: 'none' }} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Ticked lines">
        <div className="flex items-center justify-between gap-3">
          <h2 className={styles.dialogTitle} style={{ margin: 0 }}>Ticked lines ({lines.length})</h2>
          <button type="button" className="text-[12px] font-semibold text-err hover:underline" onClick={onClearAll}>
            Clear all ticks
          </button>
        </div>
        <p className={styles.dialogBody} style={{ marginTop: 8 }}>
          {sent === 0
            ? 'None of the ticked lines is in the current view, so Proceed PO would order every shortage in the view instead.'
            : `Proceed PO sends ${sent} of these ${lines.length} ${plural(lines.length, 'line', 'lines')}.`}
          {sentHidden > 0 && ` ${sentHidden} of them ${plural(sentHidden, 'is', 'are')} hidden by the search box and still sent.`}
          {notSent > 0 && sent > 0 && ` ${notSent} ${plural(notSent, 'is', 'are')} outside the date window or held for stock check, and not sent.`}
        </p>
        <div className="max-h-[50vh] overflow-y-auto rounded border border-border">
          <table className="w-full text-left text-[13px]">
            <thead className="bg-primary-soft text-[10px] font-bold uppercase tracking-wider text-ink-secondary">
              <tr>
                <th className="px-3 py-2">Sales order</th>
                <th className="px-3 py-2">Item</th>
                <th className="px-3 py-2 text-center">Qty</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.soItemId} className="border-t border-border" data-shown={l.shown}>
                  <td className="whitespace-nowrap px-3 py-2 font-semibold">{l.soDocNo ?? 'Not on this plan'}</td>
                  <td className="px-3 py-2">{l.itemCode ?? '—'}</td>
                  <td className="px-3 py-2 text-center">{l.qty ?? '—'}</td>
                  <td className="px-3 py-2">
                    <div className="flex items-center justify-end gap-2">
                      {!l.shown && (
                        <span className="whitespace-nowrap rounded-full bg-warning-bg px-2.5 py-0.5 text-[11px] font-semibold text-warning-text">
                          {l.sent ? 'Hidden by search, still sent' : 'Not shown, not sent'}
                        </span>
                      )}
                      <Button
                        type="button"
                        variant="secondary"
                        aria-label={`Untick ${l.soDocNo ?? 'line'} ${l.itemCode ?? ''}`.trim()}
                        onClick={() => onUntick(l.soItemId)}
                      >
                        Untick
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className={styles.dialogActions}>
          {hidden > 0 && (
            <Button type="button" variant="secondary" onClick={onShowHidden} title="Clears the search, the date window and Hide stock-check orders">
              Show the {hidden} hidden line{hidden === 1 ? '' : 's'}
            </Button>
          )}
          <Button type="button" onClick={onClose}>Close</Button>
        </div>
      </div>
    </div>
  );
}
