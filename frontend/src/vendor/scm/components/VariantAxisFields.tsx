import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { activeOptions, maintPickerValues, REQUIRED_VARIANT_AXES_BY_CATEGORY } from '@2990s/shared';
import { byText } from '../lib/sort-options';
import { fabricOptionLabel, type FabricLite } from '../lib/fabric-queries';
import type { MaintenanceConfig, SpecialAddonRow } from '../lib/mfg-products-queries';
import { computeTotalHeight, isTotalHeightCategory, isTotalHeightPart } from '../../shared/total-height';
import { SpecialOrders } from './SpecialOrders';
import styles from '../../../pages/scm-v2/SalesOrderDetail.module.css';

/** One variant axis as a select of the maintenance values. */
export const VariantSelect = ({
  label, options, value, onChange, placeholder = '',
}: {
  label: string;
  options: Array<{ value: string; priceSen: number }>;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) => (
  <label className={styles.field}>
    <span className={styles.fieldLabel}>{label}</span>
    <span className={styles.selectWrap}>
      <select className={styles.fieldSelect} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{placeholder}</option>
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

/** PURE. Every axis the sales order form asks for is picked (bedframe: fabric, gap, divan, leg; sofa: fabric, seat size, leg). */
export function variantComplete(itemGroup: string, variants: Record<string, unknown>): boolean {
  const axes = REQUIRED_VARIANT_AXES_BY_CATEGORY[itemGroup === 'bedframe' ? 'bedframe' : 'sofa'];
  return axes.every((a) => String(variants[a.key] ?? '').trim() !== '');
}

/** The sofa / bedframe variant axes in the sales order form's order, then Special Orders, collapsed until opened (owner 2026-12-16). `trailing` fills the grid's next cell. */
export function VariantAxisFields({
  itemGroup, variants, maint, fabrics, specialsPools, onChange, trailing,
}: {
  itemGroup: string;
  variants: Record<string, unknown>;
  maint: MaintenanceConfig;
  fabrics: FabricLite[];
  specialsPools: { bedframe: SpecialAddonRow[]; sofa: SpecialAddonRow[] };
  onChange: (next: Record<string, unknown>) => void;
  trailing: ReactNode;
}) {
  const [specialsOpen, setSpecialsOpen] = useState(false);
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
          <FabricSelect fabrics={fabrics} value={val('fabricCode')} onChange={(v) => set('fabricCode', v)} />
          <VariantSelect label="Gap" placeholder="Select…" options={maintPickerValues(maint.gaps, val('gap')).map((g) => ({ value: g, priceSen: 0 }))} value={val('gap')} onChange={(v) => set('gap', v)} />
          <VariantSelect label="Divan Height" placeholder="Select…" options={activeOptions(maint.divanHeights, val('divanHeight'))} value={val('divanHeight')} onChange={(v) => set('divanHeight', v)} />
          <VariantSelect label="Leg Height" placeholder="Select…" options={activeOptions(maint.legHeights, val('legHeight'))} value={val('legHeight')} onChange={(v) => set('legHeight', v)} />
          {trailing}
        </div>
      ) : (
        <div className={styles.formGrid4}>
          <FabricSelect fabrics={fabrics} value={val('fabricCode')} onChange={(v) => set('fabricCode', v)} />
          <VariantSelect label="Seat Size" placeholder="Select…" options={maintPickerValues(maint.sofaSizes, val('seatHeight')).map((s) => ({ value: s, priceSen: 0 }))} value={val('seatHeight')} onChange={(v) => set('seatHeight', v)} />
          <VariantSelect label="Leg Height" placeholder="Select…" options={activeOptions(maint.sofaLegHeights, val('legHeight'))} value={val('legHeight')} onChange={(v) => set('legHeight', v)} />
          {trailing}
        </div>
      )}
      <div style={{ marginTop: 'var(--space-2)' }}>
        <SpecialOrders options={itemGroup === 'bedframe' ? specialsPools.bedframe : specialsPools.sofa} variants={variants}
          onPatch={(patch) => onChange({ ...variants, ...patch })} showPrices={false} open={specialsOpen} onToggle={() => setSpecialsOpen((o) => !o)} />
      </div>
    </>
  );
}
