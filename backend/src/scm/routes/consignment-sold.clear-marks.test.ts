import { describe, expect, it } from 'vitest';
import { clearCancelledMarks } from './consignment-sold';

type Call = { table: string; op: string; filters: Array<[string, string, unknown]> };

function fakeSb(rows: Record<string, unknown[]>) {
  const calls: Call[] = [];
  return {
    calls,
    from(table: string) {
      const call: Call = { table, op: 'select', filters: [] };
      calls.push(call);
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.delete = () => { call.op = 'delete'; return b; };
      for (const m of ['eq', 'in', 'is']) b[m] = (col: string, v: unknown) => { call.filters.push([m, col, v]); return b; };
      b.then = (res: (v: unknown) => unknown) => res({ data: call.op === 'select' ? rows[table] ?? [] : null, error: null });
      return b;
    },
  };
}

describe('clearCancelledMarks (review of #6543, 2026-12-15)', () => {
  it('drops only marks whose invoice is cancelled or gone, never a mark still waiting for its invoice id', async () => {
    const sb = fakeSb({
      consignment_supplier_billings: [{ id: 'm1', purchase_invoice_id: null }, { id: 'm2', purchase_invoice_id: 'pi-cancelled' }, { id: 'm3', purchase_invoice_id: 'pi-live' }],
      purchase_invoices: [{ id: 'pi-cancelled', status: 'CANCELLED' }, { id: 'pi-live', status: 'POSTED' }],
    });
    expect(await clearCancelledMarks(sb, 2, ['k1', 'k2', 'k3'])).toBeNull();
    const del = sb.calls.find((c) => c.op === 'delete');
    expect(del?.filters).toContainEqual(['in', 'id', ['m2']]);
  });
});
