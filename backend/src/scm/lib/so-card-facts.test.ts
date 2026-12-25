import { describe, expect, test } from 'vitest';
import { assembleSoCardFacts, type SoCardDoRow, type SoCardItemRow } from './so-card-facts';

const item = (over: Partial<SoCardItemRow>): SoCardItemRow => ({ id: 'i1', doc_no: 'SO-1', item_group: 'mattress', item_code: 'M1', stock_status: 'PENDING', qty: 1, ...over });
const dord = (over: Partial<SoCardDoRow>): SoCardDoRow => ({ id: 'd1', so_doc_no: 'SO-1', do_number: 'DO-1', status: 'DRAFT', dispatched_at: null, delivered_at: null, created_at: '2026-12-01T00:00:00Z', ...over });
const run = (over: Partial<Parameters<typeof assembleSoCardFacts>[0]>) => assembleSoCardFacts({
  docNos: ['SO-1'], items: [], deliveryOrders: [], headers: [], cancelRequestedDocNos: new Set(), returnedDoIds: new Set(), deliveredServiceLines: [], ...over,
}).get('SO-1')!;

describe('assembleSoCardFacts', () => {
  test('counts goods by quantity, ready ones by stored stock status', () => {
    const f = run({ items: [item({ id: 'a', qty: 2, stock_status: 'READY' }), item({ id: 'b', qty: 3 })] });
    expect([f.goods_total, f.goods_ready]).toEqual([5, 2]);
  });

  test('the last delivery order is the newest one that is not cancelled', () => {
    const f = run({ deliveryOrders: [
      dord({ id: 'd1', do_number: 'DO-1', status: 'DELIVERED', created_at: '2026-12-01T00:00:00Z', delivered_at: '2026-12-02T00:00:00Z' }),
      dord({ id: 'd2', do_number: 'DO-2', status: 'LOADED', created_at: '2026-12-03T00:00:00Z' }),
      dord({ id: 'd3', do_number: 'DO-3', status: 'CANCELLED', created_at: '2026-12-04T00:00:00Z' }),
    ] });
    expect(f.last_do).toEqual({ number: 'DO-2', status: 'LOADED', dispatched_at: null, delivered_at: null });
    expect(f.last_do_cancelled).toBe(false);
  });

  test('only cancelled delivery orders: no last one, and the card is told so', () => {
    const f = run({ deliveryOrders: [dord({ status: 'CANCELLED' })] });
    expect(f.last_do).toBeNull();
    expect(f.last_do_cancelled).toBe(true);
  });

  test('hold, message status, cancel request and return come through per order', () => {
    const f = run({
      headers: [{ doc_no: 'SO-1', on_hold: true, hold_reason: 'Customer asked', delivery_message_status: 'Done Send' }],
      cancelRequestedDocNos: new Set(['SO-1']),
      deliveryOrders: [dord({ id: 'd9', status: 'DELIVERED' })],
      returnedDoIds: new Set(['d9']),
    });
    expect([f.on_hold, f.hold_reason, f.message_status, f.cancel_requested, f.returned]).toEqual([true, 'Customer asked', 'Done Send', true, true]);
  });

  test('an order with no header row reads as not on hold with no message', () => {
    const f = run({});
    expect([f.on_hold, f.hold_reason, f.message_status, f.cancel_requested, f.returned, f.service_only]).toEqual([false, null, null, false, false, false]);
  });

  test('service only when every line is a service line; a service line is done once its full quantity is on a delivered delivery order', () => {
    const f = run({
      items: [item({ id: 's1', item_group: 'Service', item_code: 'RC-TRP', qty: 1 }), item({ id: 's2', item_group: 'service', item_code: 'DISPOSE', qty: 2 })],
      deliveredServiceLines: [{ so_item_id: 's1', qty: 1 }, { so_item_id: 's2', qty: 1 }],
    });
    expect(f.service_only).toBe(true);
    expect(f.service_lines).toEqual([{ item_code: 'RC-TRP', done: true }, { item_code: 'DISPOSE', done: false }]);
  });

  test('goods plus service is not service only', () => {
    const f = run({ items: [item({ id: 'g' }), item({ id: 's', item_group: 'service' })] });
    expect(f.service_only).toBe(false);
    expect(f.service_lines).toHaveLength(1);
  });
});
