import { describe, expect, test } from 'vitest';
import { siReturnCreditHold } from './si-return-credit-hold';

type Row = Record<string, unknown>;
function fakeSb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    const builder: Record<string, unknown> = {
      select() { return builder; },
      eq(col: string, val: unknown) { filters.push((r) => String(r[col]) === String(val)); return builder; },
      in(col: string, vals: unknown[]) { filters.push((r) => vals.map(String).includes(String(r[col]))); return builder; },
      range() { return builder; },
      then(resolve: (v: unknown) => unknown) {
        return Promise.resolve({ data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null }).then(resolve);
      },
    };
    return builder;
  };
  return { from } as never;
}

describe('siReturnCreditHold', () => {
  /* CN-0001 credits returned goods against SI-1. Voiding SI-1 would drop the
     knock-off and leave CN-0001 as a balance the customer was never owed. */
  test('a live return credit note on the invoice holds the void', async () => {
    const sb = fakeSb({
      acc_credit_notes: [{ id: 'n1', company_id: 1, sales_invoice_id: 'si-1', note_number: 'CN-0001', status: 'POSTED', delivery_return_id: 'dr-1' }],
    });
    const v = await siReturnCreditHold(sb, 1, 'si-1');
    expect(v.ok && v.hold?.noteNumbers).toEqual(['CN-0001']);
  });

  test('a return credit note knocked off the invoice holds too', async () => {
    const sb = fakeSb({
      acc_credit_notes: [{ id: 'n2', company_id: 1, sales_invoice_id: 'si-9', note_number: 'CN-0002', status: 'POSTED', delivery_return_id: 'dr-2' }],
      acc_credit_note_allocations: [{ note_id: 'n2', company_id: 1, sales_invoice_id: 'si-1' }],
    });
    const v = await siReturnCreditHold(sb, 1, 'si-1');
    expect(v.ok && v.hold?.noteNumbers).toEqual(['CN-0002']);
  });

  test('a cancelled return note or a deposit close-out note does not hold', async () => {
    const sb = fakeSb({
      acc_credit_notes: [
        { id: 'n1', company_id: 1, sales_invoice_id: 'si-1', note_number: 'CN-0001', status: 'CANCELLED', delivery_return_id: 'dr-1' },
        { id: 'n3', company_id: 1, sales_invoice_id: 'si-1', note_number: 'CN-0003', status: 'POSTED', delivery_return_id: null },
      ],
    });
    expect(await siReturnCreditHold(sb, 1, 'si-1')).toEqual({ ok: true, hold: null });
  });
});
