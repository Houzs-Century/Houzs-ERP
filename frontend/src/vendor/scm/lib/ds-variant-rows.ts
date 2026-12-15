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
