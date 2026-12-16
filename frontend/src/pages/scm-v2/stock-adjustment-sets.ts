export type SetLine = {
  _key: string; itemCode: string; itemGroup: string; qty: number; giveDs: boolean; setGroup: string;
  variants: Record<string, unknown>;
};

export const SET_TONES = ['#2E7D5B', '#B5651D', '#3B5BA9', '#8E3B8E', '#A33A3A', '#4C7A86'] as const;

/** PURE. "Set A", "Set B", ... for the n-th set (0-based). */
export const setName = (n: number): string => `Set ${n < 26 ? String.fromCharCode(65 + n) : n + 1}`;

/** PURE. The set groups in use, in first-seen order. */
export const setGroupsOf = (lines: readonly Pick<SetLine, 'setGroup'>[]): string[] =>
  [...new Set(lines.map((l) => l.setGroup).filter(Boolean))];

/** PURE. The next unused set name. */
export const nextSetName = (lines: readonly Pick<SetLine, 'setGroup'>[]): string => {
  const used = new Set(setGroupsOf(lines));
  let n = 0;
  while (used.has(setName(n))) n += 1;
  return setName(n);
};

const family = (code: string): string => code.split('-')[0] ?? code;
const fabricOf = (v: Record<string, unknown>): string => String(v.fabricCode ?? v.fabric ?? '').trim().toUpperCase();

/** PURE. Errors that stop the save, and warnings the user confirms, for the sofa sets on an Add stock (owner 2026-12-16). */
export function setChecks(lines: readonly SetLine[]): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const g of setGroupsOf(lines)) {
    const ls = lines.filter((l) => l.setGroup === g && l.itemCode.trim());
    if (ls.length < 2) { errors.push(`${g} has only one line. A set needs two or more compartments; clear Set on a single piece.`); continue; }
    if (ls.some((l) => l.itemGroup !== 'sofa')) errors.push(`${g}: only sofa compartments make a set.`);
    if (ls.some((l) => !l.giveDs)) errors.push(`${g}: every line of a set gets a DS number; tick DS no. on each.`);
    if (ls.some((l) => l.qty <= 0)) errors.push(`${g}: a set is stock coming in; its quantities must be positive.`);
    if (new Set(ls.map((l) => l.qty)).size > 1) errors.push(`${g}: every compartment needs the same Qty (Qty 2 on each line = 2 sets).`);
    if (new Set(ls.map((l) => family(l.itemCode))).size > 1) warnings.push(`${g} mixes models: ${[...new Set(ls.map((l) => family(l.itemCode)))].join(', ')}.`);
    const fabrics = new Set(ls.map((l) => fabricOf(l.variants)).filter(Boolean));
    if (fabrics.size > 1) warnings.push(`${g} mixes fabrics: ${[...fabrics].join(', ')}.`);
  }
  return { errors, warnings };
}

export type SetValues = { variants: Record<string, unknown>; sourceBatchNo: string };
type SetValueLine = Pick<SetLine, '_key' | 'setGroup'> & SetValues & { storedKey: boolean };

const hasValues = (v: SetValues): boolean =>
  Object.values(v.variants).some((x) => (Array.isArray(x) ? x.length > 0 : x != null && String(x).trim() !== '')) || v.sourceBatchNo.trim() !== '';

/** PURE. The variants and original batch a set's lines share, read from its first line other than `exceptKey`; null when it has none. */
export function setValuesOf(lines: readonly SetValueLine[], group: string, exceptKey: string | null): SetValues | null {
  const m = lines.find((l) => l.setGroup === group && l._key !== exceptKey);
  return m ? { variants: m.variants, sourceBatchNo: m.sourceBatchNo } : null;
}

/** PURE. Every line of `group` takes `values`, like the sales order's sofa set: one edit fills the set (owner 2026-12-16). */
export function applySetValues<T extends SetValueLine>(lines: readonly T[], group: string, values: Partial<SetValues>): T[] {
  return lines.map((l) => (l.setGroup === group ? { ...l, ...values, storedKey: false } : l));
}

/** PURE. A line joins `group` and takes the set's values; when the set has none yet, the joiner's values become the set's. */
export function joinSet<T extends SetValueLine>(lines: readonly T[], key: string, group: string): T[] {
  const joiner = lines.find((l) => l._key === key);
  if (!joiner) return [...lines];
  const placed = lines.map((l) => (l._key === key ? { ...l, setGroup: group } : l));
  if (!group) return placed;
  const set = setValuesOf(lines, group, key);
  if (!set) return placed;
  return applySetValues(placed, group, hasValues(set) ? set : { variants: joiner.variants, sourceBatchNo: joiner.sourceBatchNo });
}

/** PURE. Lines picked together in the SKU dropdown go in right after `anchorKey`, in the anchor's set with the set's values. */
export function insertAfter<T extends SetValueLine>(lines: readonly T[], anchorKey: string, added: readonly T[]): T[] {
  const at = lines.findIndex((l) => l._key === anchorKey);
  if (at < 0) return [...lines, ...added];
  const anchor = lines[at]!;
  const set = anchor.setGroup ? setValuesOf(lines, anchor.setGroup, null) : null;
  const placed = added.map((l) => ({ ...l, setGroup: anchor.setGroup, ...(set ?? {}) }));
  return [...lines.slice(0, at + 1), ...placed, ...lines.slice(at + 1)];
}

/** PURE. Ticked SKUs fill the anchor (when it has no SKU) and then its set's empty rows, in order; the rest become new lines after the last filled row. An empty anchor no code lands in is cleared of its typed search text. In a set only sofa SKUs join it; any other pick becomes a plain line after it (owner 2026-12-16). */
export function spreadCodes<T extends SetValueLine & { itemCode: string }>(
  lines: readonly T[], anchorKey: string, codes: readonly string[], anchorEmpty: boolean,
  joinsSet: (code: string) => boolean, fill: (line: T, code: string) => T, make: (code: string) => T,
): T[] {
  const anchor = lines.find((l) => l._key === anchorKey);
  if (!anchor) return [...lines];
  const inSet = Boolean(anchor.setGroup);
  const setCodes = inSet ? codes.filter(joinsSet) : [...codes];
  const plainCodes = inSet ? codes.filter((c) => !joinsSet(c)) : [];
  const slots = [
    ...(anchorEmpty ? [anchorKey] : []),
    ...(inSet ? lines.filter((l) => l._key !== anchorKey && l.setGroup === anchor.setGroup && !l.itemCode.trim()).map((l) => l._key) : []),
  ].slice(0, setCodes.length);
  const codeFor = new Map(slots.map((k, i) => [k, setCodes[i]!]));
  if (anchorEmpty && !codeFor.has(anchorKey)) codeFor.set(anchorKey, '');
  const filled = lines.map((l) => (codeFor.has(l._key) ? fill(l, codeFor.get(l._key)!) : l));
  const added = setCodes.slice(slots.length).map(make);
  const withSet = insertAfter(filled, slots.at(-1) ?? anchorKey, added);
  if (!plainCodes.length) return withSet;
  const lastSetRow = withSet.reduce((at, l, i) => (l.setGroup === anchor.setGroup ? i : at), -1);
  const plain = plainCodes.map((c) => ({ ...make(c), setGroup: '' }));
  return [...withSet.slice(0, lastSetRow + 1), ...plain, ...withSet.slice(lastSetRow + 1)];
}
