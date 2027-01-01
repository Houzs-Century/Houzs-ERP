/** Splits rows into new differences and cases a written rule allows. `classify` returns a rule key or null.
 *  A rule may also limit the total units (`unitsOf`), or know only rows written up to `reviewedUntilMs` (`writtenAt`). */
export function judgeKnown({ rows, rules, classify, unitsOf = () => 0, writtenAt = () => null }) {
  const byKey = new Map(rules.map((r) => [r.key, { rule: r, rows: [] }]));
  const fresh = [];
  for (const row of rows) {
    const key = classify(row);
    if (key === null) { fresh.push(row); continue; }
    const group = byKey.get(key);
    if (!group) throw new Error(`no rule is written for "${key}"`);
    const { reviewedUntilMs } = group.rule;
    if (reviewedUntilMs != null && !(new Date(writtenAt(row) ?? NaN).getTime() <= reviewedUntilMs)) { fresh.push(row); continue; }
    group.rows.push(row);
  }
  const known = [...byKey.values()].map(({ rule, rows: hits }) => {
    const units = hits.reduce((n, r) => n + unitsOf(r), 0);
    return {
      rule, rows: hits, count: hits.length, units,
      grew: hits.length > rule.limit || (rule.unitLimit != null && units > rule.unitLimit),
    };
  });
  return { fresh, known, grew: known.filter((k) => k.grew) };
}

export function knownLines(known) {
  return known.map(({ rule, count, units }) =>
    `  known, allowed: ${count} (limit ${rule.limit}${count < rule.limit ? ', can be lowered' : ''}${unitText(rule, units)}) ${rule.label}. Rule: ${rule.where}`);
}

const unitText = (rule, units) => (rule.unitLimit == null ? '' : `; ${units} units, limit ${rule.unitLimit}`);

export const growthAlarm = ({ rule, count, units }) =>
  `known cases grew: ${count} now, ${rule.limit} reviewed${unitText(rule, units)} - ${rule.label}. Check the newest one before changing the limit.`;
