import { describe, expect, it } from 'vitest';
import { badgeCountViaSql, countSql, PAYMENT_WAITING_COUNT_SQL, SO_AMENDMENT_PENDING_SQL, statusCountSql, type CountDb } from './badge-counts-sql';
import { FAIR_PENDING_COUNT_SQL } from './fair-pending';
import { FRESH_READ } from './pgrest-sql';

function ctx(vars: Record<string, unknown>, env: { DATABASE_URL: string; DB: CountDb } | undefined): Parameters<typeof badgeCountViaSql>[0] {
  return { get: (k: string) => vars[k], env };
}

function fakeDb(n: number | Error) {
  const calls: Array<{ text: string; args: unknown[] }> = [];
  const db: CountDb = {
    prepare: (text) => ({
      bind: (...args) => ({
        first: async <T,>() => {
          calls.push({ text, args });
          if (n instanceof Error) throw n;
          return { n } as T;
        },
      }),
    }),
  };
  return { db, calls };
}

const PO = (db: CountDb, co: number | null) => countSql(db, statusCountSql('po_amendments', 'REQUESTED'), co);

describe('badgeCountViaSql', () => {
  it('counts through the request Postgres connection, for the active company', async () => {
    const { db, calls } = fakeDb(4);
    expect(await badgeCountViaSql(ctx({ companyId: 1 }, { DATABASE_URL: 'postgres://x', DB: db }), PO)).toBe(4);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual(['1']);
    expect(calls[0]!.text).toContain('scm.po_amendments');
  });

  it('counts every company when the company context is unresolved, as scopeToCompany does', async () => {
    const { db, calls } = fakeDb(7);
    expect(await badgeCountViaSql(ctx({}, { DATABASE_URL: 'postgres://x', DB: db }), PO)).toBe(7);
    expect(calls[0]!.args).toEqual([null]);
  });

  it('a caller granted no company reads 0 and nothing is read', async () => {
    const { db, calls } = fakeDb(7);
    expect(await badgeCountViaSql(ctx({ allowedCompanyIds: [] }, { DATABASE_URL: 'postgres://x', DB: db }), PO)).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('leaves the count to PostgREST when the database is not Postgres', async () => {
    const { db, calls } = fakeDb(4);
    expect(await badgeCountViaSql(ctx({ companyId: 1 }, undefined), PO)).toBeNull();
    expect(await badgeCountViaSql(ctx({ companyId: 1 }, { DATABASE_URL: '', DB: db }), PO)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('a failed query leaves the count to PostgREST, never 0', async () => {
    const { db } = fakeDb(new Error('connection closed'));
    expect(await badgeCountViaSql(ctx({ companyId: 1 }, { DATABASE_URL: 'postgres://x', DB: db }), PO)).toBeNull();
  });
});

it('every badge count names now(), so Hyperdrive never answers it from its 60 s cache', () => {
  for (const q of [FAIR_PENDING_COUNT_SQL, PAYMENT_WAITING_COUNT_SQL, SO_AMENDMENT_PENDING_SQL, statusCountSql('stock_takes', 'PENDING_APPROVAL')]) {
    expect(q).toContain(FRESH_READ);
  }
});
