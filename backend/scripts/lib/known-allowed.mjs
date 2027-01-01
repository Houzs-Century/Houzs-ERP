/** Splits rows into new differences and cases a written rule allows. `classify` returns a rule key or null. */
export function judgeKnown({ rows, rules, classify }) {
  const byKey = new Map(rules.map((r) => [r.key, { rule: r, rows: [] }]));
  const fresh = [];
  for (const row of rows) {
    const key = classify(row);
    if (key === null) { fresh.push(row); continue; }
    const group = byKey.get(key);
    if (!group) throw new Error(`no rule is written for "${key}"`);
    group.rows.push(row);
  }
  const known = [...byKey.values()].map(({ rule, rows: hits }) => ({
    rule, rows: hits, count: hits.length, grew: hits.length > rule.limit,
  }));
  return { fresh, known, grew: known.filter((k) => k.grew) };
}

export function knownLines(known) {
  return known.map(({ rule, count }) =>
    `  known, allowed: ${count} (limit ${rule.limit}${count < rule.limit ? ', can be lowered' : ''}) ${rule.label}. Rule: ${rule.where}`);
}

export const growthAlarm = ({ rule, count }) =>
  `known cases grew: ${count} now, ${rule.limit} reviewed - ${rule.label}. Check the newest one before changing the limit.`;
