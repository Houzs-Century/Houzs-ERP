import { ChevronDown } from 'lucide-react';
import { activeOptions, maintPickerValues } from '@2990s/shared';
import { byText } from '../lib/sort-options';
import { fabricOptionLabel, type FabricLite } from '../lib/fabric-queries';
import type { MaintenanceConfig, SpecialAddonRow } from '../lib/mfg-products-queries';
import { computeTotalHeight, isTotalHeightCategory, isTotalHeightPart } from '../../shared/total-height';
import { SpecialOrders } from './SpecialOrders';
import styles from '../../../pages/scm-v2/SalesOrderDetail.module.css';

/** One variant axis as a select of the maintenance values. */
export const VariantSelect = ({
  label, options, value, onChange,
}: {
  label: string;
  options: Array<{ value: string; priceSen: number }>;
  value: string;
  onChange: (v: string) => void;
}) => (
  <label className={styles.field}>
    <span className={styles.fieldLabel}>{label}</span>
    <span className={styles.selectWrap}>
      <select className={styles.fieldSelect} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value=""></option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.value}</option>
        ))}
      </select>
      <ChevronDown size={14} strokeWidth={1.75} className={styles.selectChevron} />
    </span>
  </label>
);

/** Fabric / Colour from the fabric master, stored as fabricCode (owner 2026-10-06). */
export const FabricSelect = ({
  fabrics, value, onChange,
}: {
  fabrics: FabricLite[];
  value: string;
  onChange: (v: string) => void;
}) => {
  const options = fabrics
    .filter((f) => f.is_active !== false || f.fabric_code === value)
    .sort((a, b) => byText(fabricOptionLabel(a), fabricOptionLabel(b)));
  const known = !value || options.some((f) => f.fabric_code === value);
  return (
    <label className={styles.field}>
      <span className={styles.fieldLabel}>Fabric / Colour</span>
      <span className={styles.selectWrap}>
        <select className={styles.fieldSelect} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Select…</option>
          {!known && <option value={value}>{value}</option>}
          {options.map((f) => (
            <option key={f.id} value={f.fabric_code}>{fabricOptionLabel(f)}</option>
          ))}
        </select>
        <ChevronDown size={14} strokeWidth={1.75} className={styles.selectChevron} />
      </span>
    </label>
  );
};

/** The sofa / bedframe variant axes and Special Orders, the inputs the stock adjustment form uses. */
export function VariantAxisFields({
  itemGroup, variants, maint, fabrics, specialsPools, onChange,
}: {
  itemGroup: string;
  variants: Record<string, unknown>;
  maint: MaintenanceConfig;
  fabrics: FabricLite[];
  specialsPools: { bedframe: SpecialAddonRow[]; sofa: SpecialAddonRow[] };
  onChange: (next: Record<string, unknown>) => void;
}) {
  const val = (k: string) => String(variants[k] ?? '');
  const set = (key: string, value: string) => {
    const next: Record<string, unknown> = { ...variants, [key]: value };
    if (isTotalHeightCategory(itemGroup) && isTotalHeightPart(key)) next.totalHeight = computeTotalHeight(itemGroup, next);
    onChange(next);
  };
  return (
    <>
      {itemGroup === 'bedframe' ? (
        <div className={styles.formGrid4}>
          <VariantSelect label="Divan Height" options={activeOptions(maint.divanHeights, val('divanHeight'))} value={val('divanHeight')} onChange={(v) => set('divanHeight', v)} />
          <VariantSelect label="Gap" options={maintPickerValues(maint.gaps, val('gap')).map((g) => ({ value: g, priceSen: 0 }))} value={val('gap')} onChange={(v) => set('gap', v)} />
          <VariantSelect label="Leg Height" options={activeOptions(maint.legHeights, val('legHeight'))} value={val('legHeight')} onChange={(v) => set('legHeight', v)} />
          <FabricSelect fabrics={fabrics} value={val('fabricCode')} onChange={(v) => set('fabricCode', v)} />
        </div>
      ) : (
        <div className={styles.formGrid4}>
          <VariantSelect label="Seat Size" options={maintPickerValues(maint.sofaSizes, val('seatHeight')).map((s) => ({ value: s, priceSen: 0 }))} value={val('seatHeight')} onChange={(v) => set('seatHeight', v)} />
          <VariantSelect label="Leg Height" options={activeOptions(maint.sofaLegHeights, val('legHeight'))} value={val('legHeight')} onChange={(v) => set('legHeight', v)} />
          <FabricSelect fabrics={fabrics} value={val('fabricCode')} onChange={(v) => set('fabricCode', v)} />
        </div>
      )}
      <div style={{ marginTop: 'var(--space-3)' }}>
        <SpecialOrders options={itemGroup === 'bedframe' ? specialsPools.bedframe : specialsPools.sofa} variants={variants}
          onPatch={(patch) => onChange({ ...variants, ...patch })} showPrices={false} />
      </div>
    </>
  );
}
