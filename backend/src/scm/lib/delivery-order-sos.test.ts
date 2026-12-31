import { describe, expect, it, vi } from 'vitest';
import { fakeSb } from './fake-postgrest';

const synced: string[][] = [];
vi.mock('./so-delivery-sync', () => ({ syncSoDeliveredFromDo: async (_sb: unknown, docs: string[]) => { synced.push(docs); } }));
const { soDocNosOnDelivery, syncSosOnDelivery } = await import('./delivery-order-sos');

const sbOf = (fake: unknown) => fake as Parameters<typeof soDocNosOnDelivery>[0];

const tables = () => ({
  delivery_orders: [{ id: 'do-1', so_doc_no: 'SO-A' }, { id: 'do-2', so_doc_no: null }],
  delivery_order_items: [
    { id: 'l1', delivery_order_id: 'do-1', so_item_id: 'a1' },
    { id: 'l2', delivery_order_id: 'do-1', so_item_id: 'b1' },
    { id: 'l3', delivery_order_id: 'do-1', so_item_id: null },
  ],
  mfg_sales_order_items: [{ id: 'a1', doc_no: 'SO-A' }, { id: 'b1', doc_no: 'SO-B' }, { id: 'c1', doc_no: 'SO-C' }],
});

describe('the sales orders on a delivery order', () => {
  it('names every order of a merged delivery, not only the one on its header', async () => {
    expect(await soDocNosOnDelivery(sbOf(fakeSb(tables())), 'do-1')).toEqual(['SO-A', 'SO-B']);
  });

  it('adds the order of a line that was just taken off', async () => {
    expect(await soDocNosOnDelivery(sbOf(fakeSb(tables())), 'do-1', ['c1', null])).toEqual(['SO-A', 'SO-B', 'SO-C']);
  });

  it('is empty for a delivery with no order', async () => {
    expect(await soDocNosOnDelivery(sbOf(fakeSb(tables())), 'do-2')).toEqual([]);
  });

  it('recounts all of them, and a failed read never throws into the delivery', async () => {
    await syncSosOnDelivery(sbOf(fakeSb(tables())), 'do-1', 'u1');
    expect(synced).toEqual([['SO-A', 'SO-B']]);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const down = { from: () => { throw new Error('down'); } };
    await expect(syncSosOnDelivery(sbOf(down), 'do-1', 'u1')).resolves.toBeUndefined();
    expect(synced).toHaveLength(1);
    quiet.mockRestore();
  });
});
