import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../src/types';
import { fakeSb } from '../src/scm/lib/fake-postgrest';

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
let maxRows: number | null = null;
let fault: 'none' | 'fails' | 'range_ignored' = 'none';

function fakeFrom(table: string) {
  const builder = fakeSb(tables, {}, [], [], maxRows).from(table);
  if (fault === 'none') return builder;
  const wrapped = new Proxy(builder, {
    get(target, prop, recv) {
      if (prop === 'range' && fault === 'range_ignored') return () => wrapped;
      if (prop === 'then' && fault === 'fails') {
        return (resolve: (r: unknown) => unknown) => resolve({ data: null, error: { message: 'boom' } });
      }
      const v = Reflect.get(target, prop, recv);
      return typeof v === 'function' && prop !== 'then' ? (...a: unknown[]) => { const r = (v as (...x: unknown[]) => unknown).apply(target, a); return r === target ? wrapped : r; } : v;
    },
  });
  return wrapped;
}
vi.mock('../src/db/supabase', () => ({ getSupabaseService: () => ({ from: fakeFrom }) }));

const { tmsInternal } = await import('../src/scm/routes/tms-internal');

const TOKEN = 't';
const env = { TMS_SERVICE_TOKEN: TOKEN } as unknown as Env;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function call(company = '1', token = TOKEN) {
  return tmsInternal.request('/warehouses', {
    headers: { authorization: `Bearer ${token}`, 'x-company-id': company, 'x-acting-user': 'u1' },
  }, env);
}

beforeEach(() => {
  maxRows = null;
  fault = 'none';
  tables.warehouses = [
    { id: id(2), company_id: 1, code: 'PG', name: 'Penang', is_active: true, is_default: false, location: 'secret-location' },
    { id: id(1), company_id: 1, code: 'KL', name: 'Kuala Lumpur', is_active: true, is_default: true, location: null },
    { id: id(3), company_id: 1, code: 'OLD', name: 'Old store', is_active: false, is_default: false, location: null },
    { id: id(9), company_id: 2, code: 'JB', name: 'Other company', is_active: true, is_default: false, location: null },
  ];
});

describe('GET /internal/tms/warehouses', () => {
  test('the company\'s warehouses, active and inactive, by code, in the contract shape', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      warehouses: [
        { id: id(1), code: 'KL', name: 'Kuala Lumpur', isActive: true },
        { id: id(3), code: 'OLD', name: 'Old store', isActive: false },
        { id: id(2), code: 'PG', name: 'Penang', isActive: true },
      ],
    });
  });

  test('another company sees only its own warehouses', async () => {
    const body = (await (await call('2')).json()) as { warehouses: Array<{ code: string }> };
    expect(body.warehouses.map((w) => w.code)).toEqual(['JB']);
  });

  test('a company with no warehouses gets an empty list', async () => {
    expect(await (await call('3')).json()).toEqual({ warehouses: [] });
  });

  test('a wrong token answers 401 and reads nothing', async () => {
    const res = await call('1', 'nope');
    expect(res.status).toBe(401);
  });

  test('a failed read answers 500 load_failed, never an empty list', async () => {
    fault = 'fails';
    const res = await call();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'load_failed', message: 'Could not read the warehouses' });
  });

  test('more than 1,000 warehouses all come back (PostgREST returns at most 1,000 rows a read)', async () => {
    tables.warehouses = Array.from({ length: 1205 }, (_, i) => ({
      id: id(i + 1), company_id: 1, code: `W${String(i).padStart(4, '0')}`, name: `W ${i}`, is_active: true,
    }));
    maxRows = 1000;
    const body = (await (await call()).json()) as { warehouses: Array<{ id: string }> };
    expect(body.warehouses).toHaveLength(1205);
    expect(new Set(body.warehouses.map((w) => w.id)).size).toBe(1205);
  });

  test('a read that never ends (truncated) answers load_failed, never a partial list', async () => {
    tables.warehouses = Array.from({ length: 1000 }, (_, i) => ({ id: id(i + 1), company_id: 1, code: `W${i}`, name: 'W', is_active: true }));
    maxRows = 1000;
    fault = 'range_ignored';
    const res = await call();
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toBe('load_failed');
  });

  test('each warehouse carries exactly the contract\'s fields', async () => {
    const spec = JSON.parse(readFileSync(new URL('../contracts/tms-internal.openapi.json', import.meta.url), 'utf8'));
    const props = Object.keys(spec.components.schemas.Warehouses.properties.warehouses.items.properties).sort();
    const body = (await (await call()).json()) as { warehouses: Array<Record<string, unknown>> };
    for (const w of body.warehouses) expect(Object.keys(w).sort()).toEqual(props);
  });
});
