import { describe, expect, test } from 'vitest';
import { piGrnPostedVerdict } from './pi-grn-posted-guard';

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

const tables = (grnStatus: string) => ({
  grn_items: [
    { id: 'gi-1', grn_id: 'g-1', company_id: 1 },
    { id: 'gi-2', grn_id: 'g-2', company_id: 1 },
  ],
  grns: [
    { id: 'g-1', grn_number: 'GRN-0001', status: 'POSTED', company_id: 1 },
    { id: 'g-2', grn_number: 'GRN-0002', status: grnStatus, company_id: 1 },
  ],
});

describe('piGrnPostedVerdict', () => {
  /* A draft PI saved against GRN-0002, then GRN-0002 was cancelled (its stock
     reversed). Confirming the draft must not book a payable for it. */
  test('a draft billing a cancelled GRN is refused, naming the GRN', async () => {
    const v = await piGrnPostedVerdict(fakeSb(tables('CANCELLED')), 1, ['gi-1', 'gi-2']);
    expect(v.ok && v.refusal?.error).toBe('grn_not_posted');
    expect(v.ok && v.refusal?.grnNumbers).toEqual(['GRN-0002']);
  });

  test('every GRN posted: allowed', async () => {
    expect(await piGrnPostedVerdict(fakeSb(tables('POSTED')), 1, ['gi-1', 'gi-2', null])).toEqual({ ok: true, refusal: null });
  });

  test('another company\'s GRN lines are not read', async () => {
    expect(await piGrnPostedVerdict(fakeSb(tables('CANCELLED')), 2, ['gi-2'])).toEqual({ ok: true, refusal: null });
  });

  test('no linked lines: nothing to check', async () => {
    expect(await piGrnPostedVerdict(fakeSb({}), 1, [null, undefined])).toEqual({ ok: true, refusal: null });
  });
});
