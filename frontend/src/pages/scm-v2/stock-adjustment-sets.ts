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
