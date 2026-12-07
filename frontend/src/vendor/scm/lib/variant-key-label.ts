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
