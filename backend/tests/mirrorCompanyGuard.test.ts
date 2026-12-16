import { describe, expect, test } from 'vitest';
import type { Hono } from 'hono';
import { customerMirror } from '../src/scm/routes/customer-mirror';
import { warehouseMirror } from '../src/scm/routes/warehouse-mirror';
import { amendmentMirror } from '../src/scm/routes/amendment-mirror';
import { soMirror } from '../src/scm/routes/so-mirror';

const SECRET = 'test-sync-secret';
const col = (c: string, dtype = 'text') => ({ col: c, dtype });
const COLUMNS: Record<string, Array<{ col: string; dtype: string }>> = {
  customers: [col('id', 'uuid'), col('company_id', 'bigint'), col('name')],
  warehouses: [col('id', 'uuid'), col('company_id', 'bigint'), col('code')],
  so_amendments: [col('id', 'uuid'), col('company_id', 'bigint'), col('so_doc_no'), col('amendment_no'), col('status')],
  so_amendment_lines: [col('id', 'uuid'), col('company_id', 'bigint'), col('amendment_id', 'uuid')],
  mfg_sales_orders: [col('doc_no'), col('company_id', 'bigint'), col('status')],
  mfg_sales_order_items: [col('id', 'uuid'), col('doc_no'), col('company_id', 'bigint')],
  mfg_sales_order_payments: [col('id', 'uuid'), col('so_doc_no'), col('company_id', 'bigint')],
};

function fakeDb() {
  const upserts: string[] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          if (/ON CONFLICT/.test(sql)) upserts.push(sql.replace(/\s+/g, ' '));
          return {
            run: async () => ({ success: true }),
            first: async () => null,
            all: async () => ({ results: /information_schema\.columns/.test(sql) ? COLUMNS[String(args[0])] ?? [] : [] }),
          };
        },
      };
    },
  };
  return { db, upserts };
}

async function deliver(app: Hono<any>, body: Record<string, unknown>) {
  const { db, upserts } = fakeDb();
  const res = await app.request('/', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sync-secret': SECRET },
    body: JSON.stringify(body),
  }, { DB: db, SYNC_SECRET: SECRET });
  expect(res.status, await res.clone().text()).toBe(200);
  return upserts;
}

const HOUZS_ROW_ID = '11111111-1111-4111-8111-111111111111';

describe('security audit ERP-21: a 2990 mirror upsert never overwrites a Houzs row', () => {
  test.each([
    ['customers', customerMirror, { customerId: HOUZS_ROW_ID, customer: { id: HOUZS_ROW_ID, name: 'ZZTEST' } }, ['customers']],
    ['warehouses', warehouseMirror, { warehouseId: HOUZS_ROW_ID, warehouse: { id: HOUZS_ROW_ID, code: 'ZZ' } }, ['warehouses']],
    ['amendments', amendmentMirror, {
      amendmentId: HOUZS_ROW_ID,
      header: { id: HOUZS_ROW_ID, so_doc_no: 'SO-1', amendment_no: 'AM-1', status: 'REQUESTED' },
      lines: [{ id: HOUZS_ROW_ID, amendment_id: HOUZS_ROW_ID }],
    }, ['so_amendments', 'so_amendment_lines']],
    ['sales orders', soMirror, {
      docNo: 'SO-ZZTEST-1',
      header: { doc_no: 'SO-ZZTEST-1', status: 'CONFIRMED' },
      items: [{ id: HOUZS_ROW_ID, doc_no: 'SO-ZZTEST-1' }],
      payments: [{ id: HOUZS_ROW_ID, so_doc_no: 'SO-ZZTEST-1' }],
    }, ['mfg_sales_orders', 'mfg_sales_order_items', 'mfg_sales_order_payments']],
  ] as const)('%s', async (_name, app, body, tables) => {
    const upserts = await deliver(app as Hono<any>, body as Record<string, unknown>);
    for (const t of tables) {
      const sql = upserts.find((s) => s.includes(`INSERT INTO scm."${t}"`));
      expect(sql, t).toBeDefined();
      expect(sql, t).toMatch(new RegExp(`DO UPDATE SET .* WHERE "${t}"\\.company_id = 2$`));
    }
  });
});
