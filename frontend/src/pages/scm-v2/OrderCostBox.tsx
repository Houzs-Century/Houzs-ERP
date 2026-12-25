import { useEffect, useRef, useState } from 'react';
import type { OrderCostRow } from '../../vendor/scm/lib/order-costs-queries';
import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { amountOfText, costToSave, emptyCostText, isCostText } from './order-costs-view';
import s from './OrderCosts.module.css';

/** One line's cost. What is typed is saved on Enter or on leaving the box; Esc puts the saved cost back, and so does a
 *  save that was refused. A long table drops a row scrolled far away without a blur: what was typed is saved then too. */
export function OrderCostBox({ row, onTyping, onSave }: {
  row: OrderCostRow;
  onTyping: (costSen: number | null) => void;
  onSave: (costSen: number | null) => Promise<void>;
}) {
  const [text, setText] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const showSaved = () => { setText(null); onTyping(null); };
  const leave = () => {
    if (saving || text === null) return;
    const cost = costToSave(row, text);
    if (cost === undefined) { showSaved(); return; }
    setSaving(true);
    void onSave(cost).then(() => { setSaving(false); showSaved(); });
  };
  const latestLeave = useRef(leave);
  useEffect(() => { latestLeave.current = leave; });
  useEffect(() => () => latestLeave.current(), []);

  return (
    <input
      type="text" inputMode="decimal" aria-label={`Cost of ${row.docNo} ${row.itemCode}`.trim()} readOnly={saving} aria-busy={saving}
      className={`${s.box} ${row.source === 'typed' ? s.boxTyped : ''} ${saving ? s.boxSaving : ''}`}
      value={text ?? fmtSenPlain(row.costSen)} placeholder={emptyCostText(row)}
      onClick={(e) => { if (text === null) e.currentTarget.select(); }}
      onChange={(e) => {
        if (!isCostText(e.target.value)) return;
        setText(e.target.value);
        onTyping(amountOfText(e.target.value));
      }}
      onBlur={leave}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') showSaved();
      }}
    />
  );
}
