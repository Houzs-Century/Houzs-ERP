import { describe, it, expect } from 'vitest';
import { assrAddExtraLegSql, assrNextLegSeqSql, isExtraLegType, EXTRA_LEG_TYPES } from './assr-extra-legs';

describe('assr extra-leg insert — board "Add another trip" (owner 2026-12-11: every add 500ed)', () => {
  it('inserts with a pre-computed seq and embeds no SELECT subquery in VALUES', () => {
    const sql = assrAddExtraLegSql();
    expect(sql).toMatch(/INSERT INTO assr_case_legs/i);
    expect(sql.toLowerCase()).not.toContain('select');
    expect((sql.match(/\?/g) ?? []).length).toBe(5);
  });

  it('computes the next trip number on its own statement (MAX(seq)+1, floor 2)', () => {
    const sql = assrNextLegSeqSql();
    expect(sql.toLowerCase()).toContain('select');
    expect(sql).toContain('COALESCE(MAX(seq), 1) + 1');
    expect((sql.match(/\?/g) ?? []).length).toBe(2);
  });

  it('only the board legs can repeat', () => {
    for (const t of EXTRA_LEG_TYPES) expect(isExtraLegType(t)).toBe(true);
    expect(isExtraLegType('customer_pickup')).toBe(true);
    expect(isExtraLegType('nope')).toBe(false);
  });
});
