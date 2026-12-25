import { describe, expect, it } from 'vitest';
import type { CompanyScopeCtx } from './companyScope';
import { pickedDoDates, settleDosBeforeSoDate } from './do-own-date';
import { fakeSb } from './fake-postgrest';

const ctx = { get: (k: string) => ({ companyId: 1, allowedCompanyIds: [1] } as Record<string, unknown>)[k] } as unknown as CompanyScopeCtx;
const dO = (id: string, over: Record<string, unknown>) => ({
  id, do_number: `DO-${id}`, so_doc_no: 'SO-1', company_id: 1, status: 'LOADED', amended_delivery_date: null, delivered_at: null,
  do_date: '2026-12-01', created_at: `2026-11-0${id === 'a' ? 1 : 2}T00:00:00Z`, ...over,
});
const world = (dos: Array<Record<string, unknown>>) => fakeSb({
  mfg_sales_orders: [{ doc_no: 'SO-1', company_id: 1, amended_delivery_date: '2026-12-20', customer_delivery_date: '2026-12-10' }], delivery_orders: dos,
});
const dates = async (sb: ReturnType<typeof fakeSb>) => {
  const { data } = await sb.from('delivery_orders').select('id, amended_delivery_date').order('id');
  return (data as Array<{ id: string; amended_delivery_date: string | null }>).map((d) => [d.id, d.amended_delivery_date]);
};

describe('moving an order leaves the delivery orders that must stay', () => {
  it('moving only the Balance keeps every delivery order on its present day', async () => {
    const sb = world([dO('a', {})]);
    expect(await settleDosBeforeSoDate(ctx, sb, 'SO-1', true)).toEqual([]);
    expect(await dates(sb)).toEqual([['a', '2026-12-20']]);
  });
  it('a sole delivery order drops its own date and follows the order', async () => {
    const sb = world([dO('a', { amended_delivery_date: '2026-12-05' })]);
    await settleDosBeforeSoDate(ctx, sb, 'SO-1', false);
    expect(await dates(sb)).toEqual([['a', null]]);
  });
  it('an arrived delivery order keeps its delivered day while the open one follows', async () => {
    const sb = world([dO('a', { status: 'DELIVERED', delivered_at: '2026-12-03T04:00:00+00:00' }), dO('b', {})]);
    expect((await settleDosBeforeSoDate(ctx, sb, 'SO-1', false)).map((d) => d.id)).toEqual(['b']);
    expect(await dates(sb)).toEqual([['a', '2026-12-03'], ['b', null]]);
  });
});

describe('the date a message quotes for ticked delivery orders', () => {
  it('is the ticked one, and two different dates are refused', async () => {
    const sb = world([dO('a', { amended_delivery_date: '2026-12-24' }), dO('b', { amended_delivery_date: '2026-12-28' })]);
    expect((await pickedDoDates(ctx, sb, ['b'])).dates).toEqual(new Map([['SO-1', '2026-12-28']]));
    expect((await pickedDoDates(ctx, sb, ['a', 'b'])).twoDates).toEqual(new Set(['SO-1']));
  });
  it('never reads another company delivery order', async () => {
    const sb = world([dO('a', { company_id: 9, amended_delivery_date: '2026-12-24' })]);
    expect((await pickedDoDates(ctx, sb, ['a'])).dates.size).toBe(0);
  });
});
