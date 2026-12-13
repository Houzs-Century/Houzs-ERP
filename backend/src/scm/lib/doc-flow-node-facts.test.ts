import { describe, expect, test } from 'vitest';
import { dayOf, loadNodeFacts, sumLineQty } from './doc-flow-node-facts';

type Call = { table: string; eqs: Array<[string, unknown]>; ins: Array<[string, unknown[]]> };

function fakeSb(rows: Record<string, Array<Record<string, unknown>>>, calls: Call[]) {
  return {
    from(table: string) {
      const call: Call = { table, eqs: [], ins: [] };
      calls.push(call);
      const q = {
        select: () => q,
        eq: (col: string, v: unknown) => { call.eqs.push([col, v]); return q; },
        in: (col: string, v: unknown[]) => { call.ins.push([col, v]); return q; },
        order: () => q,
        range: () => {
          const [col, vals] = call.ins[0];
          const data = (rows[table] ?? []).filter((r) => vals.includes(r[col]) && call.eqs.every(([c, v]) => r[c] === v));
          return Promise.resolve({ data, error: null });
        },
      };
      return q;
    },
  };
}

describe('doc-flow node facts', () => {
  test('dayOf cuts a timestamp to its day and ignores blanks', () => {
    expect(dayOf('2026-12-07T10:00:00+08:00')).toBe('2026-12-07');
    expect(dayOf('2026-12-07')).toBe('2026-12-07');
    expect(dayOf('')).toBeNull();
    expect(dayOf(null)).toBeNull();
  });

  test('sumLineQty adds absolute quantities per header', () => {
    const m = sumLineQty([{ h: 'a', q: 2 }, { h: 'a', q: -3 }, { h: 'b', q: '4' }, { h: null, q: 9 }], 'h', 'q');
    expect([...m.entries()]).toEqual([['a', 5], ['b', 4]]);
  });

  test('two reads per type, company scoped, and another company rows never count', async () => {
    const calls: Call[] = [];
    const sb = fakeSb({
      delivery_orders: [{ id: 'd1', do_date: '2026-12-01', company_id: 2 }, { id: 'd2', do_date: '2026-12-02', company_id: 1 }],
      delivery_order_items: [{ id: 'l1', delivery_order_id: 'd1', qty: 2, company_id: 2 }, { id: 'l2', delivery_order_id: 'd1', qty: 1, company_id: 2 }, { id: 'l3', delivery_order_id: 'd2', qty: 7, company_id: 1 }],
      mfg_sales_orders: [{ doc_no: 'SO-1', so_date: '2026-11-30', company_id: 2 }],
    }, calls);
    const { facts, failed } = await loadNodeFacts(sb, 2, [
      { key: 'do:d1', type: 'do', id: 'd1' }, { key: 'do:d2', type: 'do', id: 'd2' },
      { key: 'so:SO-1', type: 'so', id: 'SO-1' }, { key: 'opening:d1', type: 'opening', id: 'd1' },
    ]);
    expect(failed).toEqual([]);
    expect(facts.get('do:d1')).toEqual({ date: '2026-12-01', qty: 3 });
    expect(facts.has('do:d2')).toBe(false);
    expect(facts.get('so:SO-1')).toEqual({ date: '2026-11-30', qty: null });
    expect(calls).toHaveLength(4);
    expect(calls.every((c) => c.eqs.some(([col, v]) => col === 'company_id' && v === 2))).toBe(true);
  });
});
