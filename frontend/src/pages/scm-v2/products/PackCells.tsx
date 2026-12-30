import { useState } from 'react';
import { SIDES } from '../../../vendor/scm/lib/spx-parcels';
import { kgText, parsePackKg, parsePackSize, sizeText, type Measures, type Sides } from '../../../vendor/scm/lib/pack-measures';
import type { MfgProductRow } from '../../../vendor/scm/lib/mfg-products-queries';
import styles from '../Products.module.css';
import type { ProductEditPatch } from './SkuEditRow';

export const PACK_WEIGHT = 'Weight, packed (kg)';
export const PACK_SIZE = 'Size, packed (cm)';
export const PACK_HINT = 'For one piece, with its packing. Leave it empty when it is not known.';

type PackRow = Pick<MfgProductRow, 'pack_weight_g' | 'pack_length_mm' | 'pack_width_mm' | 'pack_height_mm'>;
export const packSizeOf = (r: PackRow): Sides | null =>
  (r.pack_length_mm && r.pack_width_mm && r.pack_height_mm ? [r.pack_length_mm, r.pack_width_mm, r.pack_height_mm] : null);
const BOX = { textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-13)', background: 'var(--hz-c-surface-2)', border: '1px solid var(--hz-c-primary)', borderRadius: 'var(--radius-sm)', padding: '3px 6px', outline: 'none' } as const;

function WeightInput({ grams, code, onCommit }: { grams: number | null; code: string; onCommit: (g: number | null) => void }) {
  const shown = grams === null ? '' : kgText(grams);
  const [text, setText] = useState(shown);
  const commit = () => {
    const g = parsePackKg(text);
    if (g === undefined) setText(shown);
    else if (g !== grams) onCommit(g);
  };
  return <input inputMode="decimal" aria-label={`Weight of ${code} (kg)`} placeholder="0.00" value={text} style={{ ...BOX, width: 72 }} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
}

const textsOf = (size: Sides | null): Measures['size'] => (size ? [String(size[0] / 10), String(size[1] / 10), String(size[2] / 10)] : ['', '', '']);

function SizeInput({ size, code, onCommit }: { size: Sides | null; code: string; onCommit: (size: Sides | null) => void }) {
  const [texts, setTexts] = useState(() => textsOf(size));
  const commit = () => {
    const next = parsePackSize(texts);
    if (next === undefined) setTexts(textsOf(size));
    else if (sizeText(next) !== sizeText(size)) onCommit(next);
  };
  return (
    <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) commit(); }}>
      {SIDES.map((side, i) => (
        <span key={side}>{i > 0 && 'x '}
          <input inputMode="decimal" aria-label={`${side} of ${code} (cm)`} placeholder={side.charAt(0)} value={texts[i]} style={{ ...BOX, width: 52 }}
            onChange={(e) => setTexts(texts.map((t, k) => (k === i ? e.target.value : t)) as unknown as Measures['size'])} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        </span>
      ))}
    </span>
  );
}

/** The weight and size cells of an accessory in the SKU Master's edit table. */
export function PackCells({ row, patch, onStage }: { row: MfgProductRow; patch: ProductEditPatch | undefined; onStage: (id: string, patch: ProductEditPatch) => void }) {
  const grams = patch && 'packWeightG' in patch ? patch.packWeightG ?? null : row.pack_weight_g ?? null;
  const size = patch && 'packSizeMm' in patch ? patch.packSizeMm ?? null : packSizeOf(row);
  return (
    <>
      <td className={styles.numCell}><WeightInput key={`w-${grams ?? ''}`} grams={grams} code={row.code} onCommit={(packWeightG) => onStage(row.id, { packWeightG })} /></td>
      <td className={styles.numCell}><SizeInput key={`s-${sizeText(size)}`} size={size} code={row.code} onCommit={(packSizeMm) => onStage(row.id, { packSizeMm })} /></td>
    </>
  );
}
