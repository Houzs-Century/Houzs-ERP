import { describe, expect, it } from 'vitest';
import type { Sql } from 'postgres';
import { pgTransactionSupabase } from './pg-supabase-transaction';

const capture = () => {
  const texts: string[] = [];
  const sql = { unsafe: async (text: string) => { texts.push(text); return []; } };
  return { texts, sb: pgTransactionSupabase(sql as unknown as Sql) };
};

describe('the command shim and a JSON member select (PR #6603 regression)', () => {
  it('selects the member under its alias instead of dropping the column', async () => {
    const { texts, sb } = capture();
    await sb.from('mfg_sales_order_items').select('id, cancelled, build_key:variants->buildKey').eq('doc_no', 'SO-1');
    expect(texts.find((t) => t.startsWith('SELECT'))).toContain(`SELECT "id", "cancelled", "variants"->'buildKey' AS "build_key" FROM`);
  });

  it('keeps ->> as text', async () => {
    const { texts, sb } = capture();
    await sb.from('mfg_sales_order_items').select('fabric:variants->>fabricCode').eq('doc_no', 'SO-1');
    expect(texts.find((t) => t.startsWith('SELECT'))).toContain(`"variants"->>'fabricCode' AS "fabric"`);
  });
});
