import { describe, expect, it } from 'vitest';
import { grnLineDownstream } from './grns';

type Call = { table: string; col: string; values: string[] };

/** A database that refuses a request with a list as long as the one production refused. */
function db(tables: Record<string, Array<Record<string, unknown>>>, broken?: string) {
  const calls: Call[] = [];
  const from = (table: string) => {
    let picked: Array<Record<string, unknown>> = tables[table] ?? [];
    let tooLong = false;
    const q = {
      select: () => q,
      order: () => q,
      in: (col: string, values: string[]) => {
        calls.push({ table, col, values });
        tooLong = values.join('%2C').length > 19_000;
        picked = picked.filter((r) => values.includes(String(r[col])));
        return q;
      },
      range: async (a: number, b: number) => (broken === table || tooLong
        ? { data: null, error: { message: 'Bad Request' } }
        : { data: picked.slice(a, b + 1), error: null }),
    };
    return q;
  };
  return { sb: { from }, calls };
}

const lineId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LINES = 690;
const lineIds = Array.from({ length: LINES }, (_, i) => lineId(i));
const tables = {
  purchase_invoice_items: lineIds.map((id, i) => ({ id: `pii-${i}`, grn_item_id: id, qty: 2, purchase_invoice_id: i % 2 ? 'pi-1' : 'pi-gone' })),
  purchase_return_items: [{ id: 'pri-1', grn_item_id: lineId(689), qty_returned: 1, purchase_return_id: 'pr-1' }],
  purchase_invoices: [
    { id: 'pi-1', invoice_number: 'HC-PI-2612-001', status: 'POSTED' },
    { id: 'pi-gone', invoice_number: 'HC-PI-2612-002', status: 'CANCELLED' },
  ],
  purchase_returns: [{ id: 'pr-1', return_number: 'HC-PR-2612-001', status: 'POSTED' }],
};

describe('the invoices and returns a goods receipt line went to', () => {
  it('are found for a list of 690 lines, which one request cannot carry', async () => {
    const { sb, calls } = db(tables);
    const { byLine, error } = await grnLineDownstream(sb, lineIds);
    expect(error).toBeNull();
    expect(byLine.size).toBe(LINES / 2);
    expect(byLine.get(lineId(689))).toEqual([
      { docNumber: 'HC-PI-2612-001', docType: 'PI', qty: 2, status: 'POSTED' },
      { docNumber: 'HC-PR-2612-001', docType: 'PR', qty: 1, status: 'POSTED' },
    ]);
    expect(byLine.has(lineId(0))).toBe(false);
    expect(calls.filter((c) => c.table === 'purchase_invoice_items').length).toBe(4);
  });

  it.each(['purchase_invoice_items', 'purchase_return_items', 'purchase_invoices', 'purchase_returns'])(
    'are reported as unread, not as none, when %s cannot be read', async (table) => {
      const { sb } = db(tables, table);
      const { error } = await grnLineDownstream(sb, lineIds);
      expect(error).toEqual({ message: 'Bad Request' });
    });

  it('asks nothing when there are no lines', async () => {
    const { sb, calls } = db(tables);
    expect((await grnLineDownstream(sb, [])).byLine.size).toBe(0);
    expect(calls).toEqual([]);
  });
});
