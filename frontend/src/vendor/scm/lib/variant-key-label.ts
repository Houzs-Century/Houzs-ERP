import { fmtSen } from '../../../../../shared/src/vendor/shared/format';
const AXIS_LABEL: Record<string, string> = {
  fabriccode: 'Fabric', colourcode: 'Colour', colorcode: 'Colour', fabriccolor: 'Colour',
  seatheight: 'Seat height', seatsize: 'Seat size', depth: 'Depth', gap: 'Gap',
  divanheight: 'Divan height', legheight: 'Leg height', sofalegheight: 'Leg height',
  totalheight: 'Total height', special: 'Special orders',
};

const isCodeAxis = (slug: string): boolean => AXIS_LABEL[slug] === 'Fabric' || AXIS_LABEL[slug] === 'Colour';
const INCH_AXES = new Set(['seatheight', 'seatsize', 'depth', 'gap', 'divanheight', 'legheight', 'sofalegheight', 'totalheight']);

const capitalise = (s: string): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

const axisValue = (slug: string, raw: string): string => {
  const v = raw.trim();
  if (isCodeAxis(slug)) return v.toUpperCase();
  if (slug === 'special') return v.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean).join(', ');
  if (INCH_AXES.has(slug) && /^\d+(\.\d+)?$/.test(v)) return `${v}"`;
  return /^[a-z][a-z ]*$/.test(v) ? capitalise(v) : v;
};

/** A stored variant key in the words the forms use:
 *  `fabriccode=brownie-01|seatheight=28|legheight=default` →
 *  `Fabric BROWNIE-01 · Seat height 28" · Leg height Default`. Display only:
 *  the stored key and every match on it are unchanged. '' → the label for the
 *  unclassified bucket, which callers pass because the surfaces word it
 *  differently (a picker option vs. a printed cell). */
export const variantKeyLabel = (
  key: string | null | undefined,
  emptyLabel: string,
): string => {
  const k = (key ?? '').trim();
  if (!k) return emptyLabel;
  return k.split('|').map((part) => {
    const eq = part.indexOf('=');
    if (eq < 0) return part;
    const slug = part.slice(0, eq).trim().toLowerCase();
    const value = axisValue(slug, part.slice(eq + 1));
    const label = AXIS_LABEL[slug] ?? capitalise(slug);
    return value ? `${label} ${value}` : label;
  }).join(' · ');
};

const PRINT_KEY: Record<string, string> = {
  fabriccode: '', special: '', divanheight: 'divan', legheight: 'leg',
  totalheight: 'total', seatheight: 'seat', seatsize: 'seat',
};
/** The short printed form of a server-built raw label
 *  (`fabriccode pc151-01 · divanheight 10"` → `pc151-01 · divan 10"`). */
export const printVariant = (label: string): string =>
  label.split(' · ').map((part) => {
    const sp = part.indexOf(' ');
    if (sp < 0) return part;
    const key = part.slice(0, sp).toLowerCase();
    if (!(key in PRINT_KEY)) return part;
    const short = PRINT_KEY[key];
    return short ? `${short} ${part.slice(sp + 1)}` : part.slice(sp + 1);
  }).join(' · ');

/** A stored key in the words a person reads; '' when the item has no variant. */
export const variantWords = (key: string | null | undefined): string => variantKeyLabel(key, '');

export type SetRow = { warehouse: string; category: string; itemCode: string; variantKey: string; valueSen: number; batches?: string[] };
export type SofaSet = { sortKey: string; label: string };

/** Owner 2026-12-01: a sofa set is its batch no (the PO it came in on) plus its model, so
 *  pieces sharing a batch and a model in one warehouse are one set (5539 2A + L and 5535 2S
 *  on one PO are two sets). A row with no batch (older stock) falls back to the
 *  model (code before the first '-', as procurement-overview.ts groups it) + variant. */
export function sofaSets(rows: readonly SetRow[]): Map<SetRow, SofaSet> {
  const groups = new Map<string, SetRow[]>();
  for (const r of rows) {
    if (r.category !== 'SOFA') continue;
    const batches = r.batches ?? [];
    const model = r.itemCode.split('-')[0] || r.itemCode;
    const key = batches.length ? `B|${batches.join(', ')} · ${model}|${r.warehouse}` : `M|${model} · ${variantWords(r.variantKey)}|${r.warehouse}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out = new Map<SetRow, SofaSet>();
  for (const [key, members] of groups) {
    const name = key.split('|')[1]!;
    const total = members.reduce((a, r) => a + r.valueSen, 0);
    const label = `${name} · ${members.length} ${members.length === 1 ? 'pc' : 'pcs'} · ${fmtSen(total)}`;
    for (const r of members) out.set(r, { sortKey: key, label });
  }
  return out;
}

/** PURE. 'XAMMAR-2A(RHF)' + 'XAMMAR-L(LHF)' -> 'XAMMAR-2A(RHF)+L(LHF)'; codes of different models stay whole. */
export function setCodes(codes: readonly string[]): string {
  const model = (c: string) => (c.includes('-') ? c.slice(0, c.indexOf('-') + 1) : null);
  const m = model(codes[0] ?? '');
  if (m && codes.every((c) => model(c) === m)) return m + codes.map((c) => c.slice(m.length)).join('+');
  return codes.join('+');
}

/** The variant rows a DS sticker and the DS page print for each category, in the owner's fixed order (2026-12-16). */
export const CATEGORY_ROWS: Record<string, ReadonlyArray<readonly [string, readonly string[]]>> = {
  SOFA: [
    ['Colour/Fabric', ['fabriccode', 'colourcode', 'colorcode', 'fabriccolor']],
    ['Seat height', ['seatheight', 'seatsize']],
    ['Leg height', ['legheight', 'sofalegheight']],
    ['Special', ['special']],
  ],
  BEDFRAME: [
    ['Fabric', ['fabriccode', 'colourcode', 'colorcode', 'fabriccolor']],
    ['Gap', ['gap']],
    ['Divan height', ['divanheight']],
    ['Leg height', ['legheight']],
    ['Total height', ['totalheight']],
    ['Special', ['special']],
  ],
  MATTRESS: [['Size', ['size', 'mattresssize']]],
};

const CODE_LABELS = new Set(['Colour/Fabric', 'Fabric']);

/** PURE. The `slug -> value` pairs of a stored variant key, blanks dropped. */
export function variantParts(variantKey: string): Map<string, string> {
  const parts = new Map<string, string>();
  for (const p of variantKey.split('|')) {
    const eq = p.indexOf('=');
    if (eq < 0) continue;
    const v = p.slice(eq + 1).trim();
    if (v) parts.set(p.slice(0, eq).trim().toLowerCase(), v);
  }
  return parts;
}

const show = (label: string, v: string): string => {
  if (CODE_LABELS.has(label)) return v.toUpperCase();
  if (label === 'Special') return v.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean).join(', ');
  return /^\d+(\.\d+)?$/.test(v) ? `${v}"` : v.toUpperCase();
};

const sizeFromCode = (itemCode: string): string | null => /\(([A-Z]{1,3})\)\s*$/i.exec(itemCode)?.[1]?.toUpperCase() ?? null;

/** True when the category keys a variant on its stock (sofa, bedframe), so Fill variant and the No variant chip apply. */
export const categoryHasVariantAxes = (category: string | null): boolean => {
  const c = (category ?? '').toUpperCase();
  return c === 'SOFA' || c === 'BEDFRAME';
};

/**
 * PURE. Every variant row the category uses, in a fixed order, with "-" when the piece has none.
 * A category with no fixed rows prints what the key holds.
 */
export function variantRowsFor(category: string | null, variantKey: string, itemCode: string): Array<[string, string]> {
  const parts = variantParts(variantKey);
  const cat = (category ?? '').toUpperCase();
  if (!(cat in CATEGORY_ROWS)) return [...parts].map(([slug, v]) => [slug, v.toUpperCase()]);
  return CATEGORY_ROWS[cat]!.map(([label, slugs]) => {
    const raw = slugs.map((s) => parts.get(s)).find((v) => v != null);
    if (raw != null) return [label, show(label, raw)];
    if (label === 'Size') return [label, sizeFromCode(itemCode) ?? '-'];
    return [label, '-'];
  });
}

/** PURE. One short line for a table cell: `MODENZA-07 · 32" · +specials`. '' when the key is blank. */
export function compactVariant(variantKey: string): string {
  const parts = variantParts(variantKey);
  const out: string[] = [];
  const fabric = parts.get('fabriccode') ?? parts.get('colourcode') ?? parts.get('colorcode') ?? parts.get('fabriccolor');
  if (fabric) out.push(fabric.toUpperCase());
  for (const slug of ['seatheight', 'seatsize', 'gap', 'divanheight', 'legheight', 'sofalegheight', 'totalheight', 'size']) {
    const v = parts.get(slug);
    if (v) out.push(/^\d+(\.\d+)?$/.test(v) ? `${v}"` : v.toUpperCase());
  }
  if (parts.get('special')) out.push('+specials');
  return out.join(' · ');
}
