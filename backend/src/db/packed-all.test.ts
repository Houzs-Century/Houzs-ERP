import type { Sql } from 'postgres';
import { describe, expect, it } from 'vitest';
import { d1Compat, packedAll } from './d1-compat';

const recording = () => {
  const asked: { text: string; params: unknown[] }[] = [];
  const sql = {
    unsafe: async (text: string, params: unknown[]) => {
      asked.push({ text, params });
      return text.includes('pgp_sym_encrypt') ? [{ packed: 'AAAAAFt7ImlkIjo3fV0=' }] : [{ id: 7 }];
    },
  } as unknown as Sql;
  return { asked, db: d1Compat(() => sql) as unknown as D1Database };
};

describe('packedAll', () => {
  it('switched on, the read goes out packed with its values bound, and opens to the rows', async () => {
    const { asked, db } = recording();
    const { results } = await packedAll({ DB_PACKED: 'on' }, db.prepare('SELECT id FROM t WHERE a = ? AND b = ?').bind('x', 2));
    expect(results).toEqual([{ id: 7 }]);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.text).toContain('SELECT id FROM t WHERE a = $1 AND b = $2');
    expect(asked[0]!.params).toEqual(['x', 2]);
  });

  it.each([{}, { DB_PACKED: 'off' }])('switched off (%o), the statement is sent as it was', async (env) => {
    const { asked, db } = recording();
    const { results } = await packedAll(env, db.prepare('SELECT id FROM t WHERE a = ?').bind('x'));
    expect([...results]).toEqual([{ id: 7 }]);
    expect(asked.map((q) => q.text)).toEqual(['SELECT id FROM t WHERE a = $1']);
  });
});
