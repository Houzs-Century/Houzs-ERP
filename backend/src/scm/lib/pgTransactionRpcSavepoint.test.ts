import { describe, expect, test } from 'vitest';
import { pgTransactionSupabase } from './pg-supabase-transaction';

function recorder(failOn: RegExp) {
  const statements: string[] = [];
  let aborted = false;
  const unsafe = (text: string) => {
    statements.push(text);
    if (/^ROLLBACK TO SAVEPOINT/.test(text)) { aborted = false; return Promise.resolve([]); }
    if (aborted && !/^(RELEASE )?SAVEPOINT/.test(text)) return Promise.reject(new Error('current transaction is aborted'));
    if (failOn.test(text)) { aborted = true; return Promise.reject(new Error('fn_reverse_do_out refused')); }
    return Promise.resolve([{ n: 1, movement_id: 'm-new' }]);
  };
  const savepoint = async (run: (inner: { unsafe: typeof unsafe }) => PromiseLike<unknown>) => {
    statements.push('SAVEPOINT driver');
    try { return await run({ unsafe }); }
    catch (e) { await unsafe('ROLLBACK TO SAVEPOINT driver'); throw e; }
  };
  return { sql: { unsafe, savepoint } as unknown as Parameters<typeof pgTransactionSupabase>[0], statements };
}

describe('stock RPCs run under their own savepoint inside runScmPgCommand (DO cancel fallback, 4A)', () => {
  test('a failed fn_reverse_do_out is rolled back to its savepoint, so the fallback still runs', async () => {
    const { sql, statements } = recorder(/fn_reverse_do_out/);
    const sb = pgTransactionSupabase(sql);
    const first = await sb.rpc('fn_reverse_do_out', { p_do_id: 'do-1', p_performed_by: null, p_batched_only: false });
    expect(first.error?.message).toContain('refused');
    const second = await sb.rpc('fn_return_do_units_at_cost', {
      p_do_id: 'do-1', p_warehouse_id: 'wh-1', p_product_code: 'X', p_variant_key: '', p_batch_no: null,
      p_qty: 2, p_correction_seq: 1, p_performed_by: null, p_notes: 'n',
    });
    expect(second.error).toBeNull();
    const kinds = statements.map((s) => s.split(' ').slice(0, 3).join(' '));
    expect(kinds.filter((k) => k.startsWith('ROLLBACK TO'))).toHaveLength(1);
    expect(statements.findIndex((s) => s.startsWith('ROLLBACK TO'))).toBeLessThan(statements.findIndex((s) => s.includes('fn_return_do_units_at_cost')));
    expect(statements.filter((s) => s.startsWith('SAVEPOINT'))).toHaveLength(2);
  });
});
