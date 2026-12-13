import { describe, expect, test } from 'vitest';
import { loadMrpHoldSos, mrpHoldKey, normalizeHoldSos, saveMrpHoldSos } from './mrp-hold-list';

function fakeDb() {
  const rows = new Map<string, string>();
  const db = {
    prepare: (sql: string) => ({
      bind: (...args: string[]) => ({
        first: async () => (rows.has(args[0]!) ? { value: rows.get(args[0]!)! } : null),
        run: async () => { if (/INSERT INTO app_settings/.test(sql)) rows.set(args[0]!, args[1]!); },
      }),
    }),
  };
  return { rows, db: db as unknown as Parameters<typeof loadMrpHoldSos>[0] };
}

describe('mrp hold list', () => {
  test('normalises SO numbers and drops what is not one', () => {
    expect(normalizeHoldSos([' hc-so-002995 ', 'HC-SO-002995', 'HC-SO-2610-269', '', 'a b', 7, null]))
      .toEqual(['HC-SO-002995', 'HC-SO-2610-269']);
    expect(normalizeHoldSos('HC-SO-002995')).toEqual([]);
  });

  test('a saved list reads back for its own company only', async () => {
    const { db, rows } = fakeDb();

    expect(await saveMrpHoldSos(db, 1, ['hc-so-011246', 'HC-SO-011246'])).toEqual(['HC-SO-011246']);

    expect(await loadMrpHoldSos(db, 1)).toEqual(['HC-SO-011246']);
    expect(await loadMrpHoldSos(db, 2)).toEqual([]);
    expect([...rows.keys()]).toEqual([mrpHoldKey(1)]);
  });

  test('an unreadable stored value reads as an empty list', async () => {
    const { db, rows } = fakeDb();
    rows.set(mrpHoldKey(1), '{not json');

    expect(await loadMrpHoldSos(db, 1)).toEqual([]);
  });
});
