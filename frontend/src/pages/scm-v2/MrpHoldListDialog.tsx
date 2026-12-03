import { useState } from 'react';
import { Button } from '../../components/Button';
import { useSaveMrpHoldList } from '../../vendor/scm/lib/mrp-queries';
import { STOCK_CHECK_LINE_COUNT, parseHoldSoText } from './mrp-stock-check-hold';
import styles from './Mrp.module.css';

/** Edits the extra SO numbers held off the MRP ordering list (owner 2026-12-03). */
export function MrpHoldListDialog({ soDocNos, onClose }: { soDocNos: readonly string[]; onClose: () => void }) {
  const save = useSaveMrpHoldList();
  const [text, setText] = useState<string>(soDocNos.join('\n'));
  const parsed = parseHoldSoText(text);

  return (
    <div className={styles.dialogBackdrop} onClick={onClose}>
      <div className={styles.dialog} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <h2 className={styles.dialogTitle}>Stock-check orders</h2>
        <p className={styles.dialogBody}>
          The {STOCK_CHECK_LINE_COUNT} lines on the 3 Dec 2026 stock-check list are always held. Add any
          other sales order here, one SO number per line, to hold the whole order as well. Held orders
          are hidden while <strong>Hide stock-check orders</strong> is ticked; nothing else about them changes.
        </p>
        <label className={styles.dialogField}>
          <span className={styles.filterLabel}>Extra SO numbers ({parsed.length})</span>
          <textarea
            className={styles.filterSelect}
            style={{ minHeight: 180, height: 180, padding: 8, fontFamily: 'monospace' }}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="HC-SO-012345"
            aria-label="Extra SO numbers"
          />
        </label>
        <div className={styles.dialogActions}>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button
            type="button"
            disabled={save.isPending}
            onClick={() => save.mutate(parsed, { onSuccess: onClose })}
          >
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
    </div>
  );
}
