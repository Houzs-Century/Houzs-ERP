import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareCeilings, riskOf, scanReads, selfTest } from '../scripts/lib/unpaged-read-scan.mjs';

const rules = JSON.parse(readFileSync(resolve(__dirname, '../scripts/data/unpaged-read-baseline.json'), 'utf8'));
const risks = (text) => scanReads(text).map((r) => riskOf(r, rules));

describe('unpaged read scan', () => {
  it('recognises its own examples, and says so when it does not', () => {
    expect(selfTest(rules)).toEqual([]);
  });

  it('flags a whole-table read of a table that grows', () => {
    expect(risks("const { data } = await sb.from('acc_settlement_rows').select('batch_id').eq('company_id', co);")).toEqual(['unpaged']);
  });

  it('flags a limit above what the database will answer', () => {
    expect(risks("await sb.from('dead_stock_tags').select('*').limit(5000);")).toEqual(['unpaged']);
  });

  it('flags a list of parents whose lines can pass the cap', () => {
    expect(risks("await sb.from('grn_items').select('*').in('purchase_order_item_id', ids);")).toEqual(['unpaged']);
  });

  it('flags pages that can repeat or skip a row', () => {
    expect(risks("await readAll((f, t) => sb.from('grns').select('*').order('received_at').range(f, t));")).toEqual(['unordered']);
  });

  it('accepts a paged read, one document and a lookup by key', () => {
    expect(risks("await readAll((f, t) => sb.from('grns').select('*').order('id').range(f, t));")).toEqual([null]);
    expect(risks("await sb.from('grn_items').select('*').eq('grn_id', id);")).toEqual([null]);
    expect(risks("await sb.from('grns').select('*').in('id', ids);")).toEqual([null]);
  });

  it('compares per file and per risk, both ways', () => {
    const now = { a: { unpaged: 2 }, b: { unordered: 1 } };
    const was = { a: { unpaged: 1 }, c: { unpaged: 3 } };
    const { grown, slack } = compareCeilings(now, was);
    expect(grown).toEqual([{ file: 'a', risk: 'unpaged', was: 1, now: 2 }, { file: 'b', risk: 'unordered', was: 0, now: 1 }]);
    expect(slack).toEqual([{ file: 'c', risk: 'unpaged', was: 3, now: 0 }]);
  });
});
