import { describe, expect, it } from 'vitest';
import { fakeSb } from './fake-postgrest';
import { buildSoFunnelValues, resolveSoColumnFunnels } from './so-list-column-funnels';

type Row = Record<string, unknown>;
const c = { get: (k: string) => (k === 'companyId' ? 1 : undefined) };
const so = (over: Row): Row => ({ doc_no: 'X', company_id: 1, status: 'CONFIRMED', so_date: '2026-09-01', ...over });

async function values(rows: Row[], more: Record<string, Row[]> = {}, canFinance = false) {
  const sb = fakeSb({ mfg_sales_orders_with_payment_totals: rows, mfg_sales_orders: [], staff: [], warehouses: [], ...more });
  const out = await buildSoFunnelValues(sb, c, null, canFinance, null);
  if (out.error !== null) throw new Error(out.error);
  return out.values;
}

describe('the Sales Order funnel value lists', () => {
  it('lists every value across the company, blanks as an empty value, other companies never', async () => {
    const v = await values([
      so({ doc_no: 'A', city: 'KL', local_total_sen: 1000 }),
      so({ doc_no: 'B', city: null, local_total_sen: 2000, currency: 'USD' }),
      so({ doc_no: 'C', city: 'SECRET', company_id: 2 }),
    ]);
    expect(v.city).toEqual(['KL', '—']);
    expect(v.amount).toEqual(['1000', '2000']);
    expect(v.currency).toEqual(['MYR', 'USD']);
    expect(v.erp_doc_no).toEqual(['A', 'B']);
  });

  it('spells the derived cells as the grid does', async () => {
    const v = await values(
      [
        so({ doc_no: 'A', ref: null, customer_so_no: 'CUST-1', salesperson_id: 'aaaaaaaa-0000-0000-0000-000000000001', agent: null, sales_location: 'Johor Bahru' }),
        so({ doc_no: 'B', ref: null, customer_so_no: null, agent: 'NICO', debtor_code: null, so_line_warehouse_ids: ['w1', 'w2'] }),
      ],
      {
        mfg_sales_orders: [{ doc_no: 'B', company_id: 1, linked_ac_docno: 'SO-AC-1' }],
        staff: [{ id: 'aaaaaaaa-0000-0000-0000-000000000001', name: 'ALICE TAN' }],
        warehouses: [
          { id: 'w1', company_id: 1, code: 'BALAKONG', name: 'x' },
          { id: 'w3', company_id: 1, code: 'C&C K.J', name: 'no order uses it' },
          { id: 'w2', company_id: 2, code: 'ELSEWHERE', name: 'y' },
        ],
      },
    );
    expect(v.doc_no).toEqual(['A', 'SO-AC-1']);
    expect(v.reference).toEqual(['CUST-1', '—']);
    expect(v.salesperson).toContain('ALICE TAN');
    expect(v.debtor_code).toContain('300-C002');
    expect(v.sales_location).toEqual(['BALAKONG', 'Johor Bahru', '—']);
  });

  it('lists the Ref No. last typed, not the number the AutoCount import left in ref (owner 2026-12-10)', async () => {
    const v = await values([
      so({ doc_no: 'A', ref: 'AC-ORIGINAL-1', customer_so_no: 'EDITED-1' }),
      so({ doc_no: 'B', ref: 'AC-ONLY-2', customer_so_no: null }),
    ]);
    expect(v.reference).toEqual(['AC-ONLY-2', 'EDITED-1']);
  });

  it('offers a state once, whichever way it was saved, and the pick matches every spelling', async () => {
    const v = await values([
      so({ doc_no: 'A', customer_state: 'Penang' }),
      so({ doc_no: 'B', customer_state: 'Pulau Pinang' }),
      so({ doc_no: 'C', customer_state: 'P.PINANG ' }),
      so({ doc_no: 'D', customer_state: 'Malacca' }),
    ]);
    expect(v.customer_state).toEqual(['Melaka', 'Pulau Pinang']);
    const read = await resolveSoColumnFunnels(fakeSb({}), c, { customer_state: ['Pulau Pinang'] });
    if (!read.ok) throw new Error('funnel refused');
    const terms = read.ors[0].split(',');
    for (const want of ['PENANG', 'PULAU PINANG', 'P.PINANG']) expect(terms).toContain(`customer_state.ilike.${want}`);
  });

  it('offers finance column values only to a finance viewer', async () => {
    const rows = [so({ doc_no: 'A', total_cost_sen: 700 })];
    expect((await values(rows)).total_cost_sen).toBeUndefined();
    expect((await values(rows, {}, true)).total_cost_sen).toEqual(['700']);
  });
});
