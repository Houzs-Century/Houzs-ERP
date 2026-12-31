import type { Sql } from 'postgres';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { soCustomerRowsSql } from '../scm/lib/so-customers-sql';
import { soFunnelRowsSql } from '../scm/lib/so-funnel-values-sql';
import { listAssrCases } from '../services/assr';
import { listShareEvents } from '../services/shareCalendar';
import type { Env } from '../types';
import { d1Compat } from './d1-compat';

const { asked, client } = vi.hoisted(() => {
  const asked: string[] = [];
  return { asked, client: { unsafe: async (text: string) => {
    asked.push(text);
    if (text.includes('pgp_sym_encrypt')) return [{ packed: 'AAAAAFtd' }];
    return text.startsWith('SELECT COUNT(*)') ? [{ count: 0 }] : [];
  } } };
});
vi.mock('./pg', async (original) => ({ ...await original<typeof import('./pg')>(), getSql: () => client }));

const everyRow = (q: { gt(column: string, value: number): unknown }) => q.gt('company_id', 0);

describe('DB_PACKED reaches each list read', () => {
  beforeEach(() => { asked.length = 0; });

  it.each<[string, number, (env: Env) => Promise<unknown>]>([
    ['the customer list', 1, (env) => soCustomerRowsSql(env, everyRow)],
    ['the filter values', 2, (env) => soFunnelRowsSql(env, ['doc_no'], everyRow)],
    ['the service cases', 1, (env) => listAssrCases(env, {})],
    ['a share calendar', 1, (env) => listShareEvents(env, { column: 'brand', value: 'x' })],
  ])('%s', async (_name, lists, read) => {
    const packedWhen = async (DB_PACKED: string) => {
      asked.length = 0;
      const DB = d1Compat(() => client as unknown as Sql);
      await read({ DB, DATABASE_URL: 'postgres://test', DB_PACKED } as unknown as Env);
      expect(asked.length).toBeGreaterThanOrEqual(lists);
      return asked.filter((text) => text.includes('pgp_sym_encrypt')).length;
    };
    expect(await packedWhen('on')).toBe(lists);
    expect(await packedWhen('off')).toBe(0);
  });
});
