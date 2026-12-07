// ----------------------------------------------------------------------------
// POS My orders — a manager may pick the salespeople who report to them
// (2990 ticket 2990-0073, 2026-12-07).
//
// A salesperson asked to see three named colleagues' sales. The reporting line
// (users.manager_id) already decides which sales documents a caller may open in
// the ERP (salesScope.resolveSalesScopeIds). The POS board (/mine) and its KPI
// cards (/pos/sales-stats) did not use it: only view_all or a director could
// pick another person. Now a caller may also pick anyone under them in that
// tree. Setting manager_id in Team is the approval.
// ----------------------------------------------------------------------------
import { describe, expect, test } from 'vitest';
import posSrc from '../src/routes/pos.ts?raw';
import mineSrc from '../src/scm/routes/mfg-sales-orders/mine.ts?raw';
import { pickReport, reportStaff } from '../src/scm/lib/salesScope';

const code = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** A fake D1 over two tables: users(id, manager_id) and scm.staff(id, user_id, name). */
function fakeEnv(users: Array<[number, number | null]>, staff: Array<[string, number, string]>) {
  return {
    DB: {
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            const ids = args.map(Number);
            return {
              async all() {
                if (/FROM users WHERE manager_id IN/.test(sql)) {
                  return { results: users.filter(([, m]) => m != null && ids.includes(m)).map(([id]) => ({ id })) };
                }
                if (/FROM scm\.staff WHERE user_id IN/.test(sql)) {
                  return {
                    results: staff
                      .filter(([, uid]) => ids.includes(uid))
                      .map(([id, , name]) => ({ id, name }))
                      .sort((a, b) => a.name.localeCompare(b.name)),
                  };
                }
                throw new Error(`unexpected SQL: ${sql}`);
              },
            };
          },
        };
      },
    },
  } as never;
}

// 1 = the manager; 2, 3 report to 1; 4 reports to 3; 5 reports to nobody.
const USERS: Array<[number, number | null]> = [[1, null], [2, 1], [3, 1], [4, 3], [5, null]];
const STAFF: Array<[string, number, string]> = [
  ['s-1', 1, 'PENG'], ['s-2', 2, 'SCARLETT'], ['s-3', 3, 'JAMES'], ['s-4', 4, 'ELVIS'], ['s-5', 5, 'OTHER'],
];

describe('reportStaff — who reports to the caller', () => {
  test('every level below the caller, by name, never the caller', async () => {
    const r = await reportStaff(fakeEnv(USERS, STAFF), 1);
    expect(r).toEqual([
      { id: 's-4', name: 'ELVIS' },
      { id: 's-3', name: 'JAMES' },
      { id: 's-2', name: 'SCARLETT' },
    ]);
  });

  test('nobody reports to a plain salesperson', async () => {
    expect(await reportStaff(fakeEnv(USERS, STAFF), 2)).toEqual([]);
  });

  test('no caller id, no reports (fail closed)', async () => {
    expect(await reportStaff(fakeEnv(USERS, STAFF), null)).toEqual([]);
    expect(await reportStaff(fakeEnv(USERS, STAFF), undefined)).toEqual([]);
  });
});

describe('pickReport — may the caller pick this salesperson?', () => {
  const reports = [{ id: 's-2', name: 'SCARLETT' }, { id: 's-3', name: 'JAMES' }];
  test('a report, by staff id', () => {
    expect(pickReport(reports, 's-2')).toEqual({ id: 's-2', name: 'SCARLETT' });
  });
  test('anyone else, "all", empty or missing: no', () => {
    expect(pickReport(reports, 's-5')).toBeNull();
    expect(pickReport(reports, 'all')).toBeNull();
    expect(pickReport(reports, '')).toBeNull();
    expect(pickReport(reports, null)).toBeNull();
    expect(pickReport(reports, 'SCARLETT')).toBeNull(); // id only, never a name
  });
});

describe('the two POS reads use it', () => {
  test('sales-stats targets a report and lists them for the picker', () => {
    const POS = code(posSrc);
    expect(POS).toMatch(/reportStaff\(c\.env, uid\)/);
    expect(POS).toMatch(/pickReport\(reports, wantSalesperson\)/);
    expect(POS).toMatch(/reports,\s*\n?\s*place, places/);
  });

  test('/mine targets a report when the caller has no view_all', () => {
    const MINE = code(mineSrc);
    expect(MINE).toMatch(/pickReport\(\s*await reportStaff\(c\.env, c\.get\('houzsUser'\)\?\.id\),\s*wantSalesperson,?\s*\)/);
  });
});
