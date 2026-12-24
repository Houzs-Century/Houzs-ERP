import { beforeEach, describe, expect, test } from 'vitest';
import { fakeSb } from '../src/scm/lib/fake-postgrest';
import { postageLockRefusal, savedDoLockRefusal } from '../src/scm/lib/postage-goods-lock';

type Row = Record<string, unknown>;
type Sb = Parameters<typeof postageLockRefusal>[0];
const tables: Record<string, Row[]> = {};
const sb = () => fakeSb(tables, {}, [], [], null) as unknown as Sb;

const order = (id: string, over: Row): Row => ({ id, do_number: id, company_id: 1, status: 'DRAFT', delivery_type: 'LORRY', so_doc_no: null, warehouse_id: 'W1', migrated_no_stock: false, courier_order_ref: null, ...over });
const line = (doId: string, soItemId: string, qty: number, over: Row = {}): Row => ({ id: `${doId}-${soItemId}`, delivery_order_id: doId, company_id: 1, so_item_id: soItemId, item_code: 'PILLOW', item_group: 'accessory', description: 'Pillow', qty, ...over });
const soLine = (id: string, doc: string, qty: number, over: Row = {}): Row => ({ id, doc_no: doc, company_id: 1, item_code: 'PILLOW', item_group: 'accessory', qty, cancelled: false, warehouse_id: 'W1', line_no: 1, ...over });
const onHand = (qty: number) => { tables.inventory_balances = [{ company_id: 1, warehouse_id: 'W1', item_code: 'PILLOW', variant_key: '', qty }]; };
const confirmLorry = () => savedDoLockRefusal(sb(), 1, 'LORRY-1');
const HELD = { status: 409, body: { error: 'held_for_postage', message: "1 Pillow set aside for postage: POST-1 is waiting for the courier's answer. Try again when that DO is confirmed or cancelled." } };

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  tables.mfg_sales_orders = [{ doc_no: 'SO-1', company_id: 1, status: 'CONFIRMED' }, { doc_no: 'SO-2', company_id: 1, status: 'CONFIRMED' }];
  tables.mfg_sales_order_items = [soLine('A', 'SO-1', 1), soLine('B', 'SO-2', 1)];
  tables.delivery_orders = [order('POST-1', { delivery_type: 'POSTAGE', courier_order_ref: 'R-1' }), order('LORRY-1', {})];
  tables.delivery_order_items = [line('POST-1', 'A', 1), line('LORRY-1', 'B', 1)];
  onHand(1);
});

describe('goods of a postage DO that waits for the courier', () => {
  test('another SO cannot take the last unit', async () => {
    expect(await confirmLorry()).toEqual(HELD);
  });

  test('another SO takes a unit that is not set aside', async () => {
    onHand(2);
    expect(await confirmLorry()).toBeNull();
  });

  test('the same SO line cannot go on a second DO, however much stock there is', async () => {
    onHand(50);
    tables.delivery_order_items = [line('POST-1', 'A', 1), line('LORRY-1', 'A', 1)];
    expect(await confirmLorry()).toEqual(HELD);
  });

  test('the rest of the same SO line can still go', async () => {
    onHand(3);
    tables.mfg_sales_order_items![0]!.qty = 3;
    tables.delivery_order_items = [line('POST-1', 'A', 1), line('LORRY-1', 'A', 2)];
    expect(await confirmLorry()).toBeNull();
  });

  test.each<[string, Row]>([
    ['a plain draft holds nothing', { courier_order_ref: null }],
    ['a confirmed one holds nothing: its stock already left', { status: 'LOADED' }],
    ['a cancelled one holds nothing', { status: 'CANCELLED' }],
    ['goods in another warehouse are not the same goods', { warehouse_id: 'W2' }],
    ['another company holds nothing here', { company_id: 2 }],
  ])('%s', async (_name, change) => {
    Object.assign(tables.delivery_orders![0]!, change);
    expect(await confirmLorry()).toBeNull();
  });

  test('two that both wait do not stop each other', async () => {
    Object.assign(tables.delivery_orders![1]!, { delivery_type: 'POSTAGE', courier_order_ref: 'R-2' });
    expect(await confirmLorry()).toBeNull();
  });

  test('two lines of one delivery cannot both pass on the same free unit', async () => {
    onHand(2);
    const taken = (lineRef: string) => ({ lineRef, soItemId: null, itemCode: 'PILLOW', itemGroup: 'accessory', qty: 1 });
    expect(await postageLockRefusal(sb(), 1, { doId: null, warehouseId: 'W1', lines: [taken('x')] })).toBeNull();
    expect(await postageLockRefusal(sb(), 1, { doId: null, warehouseId: 'W1', lines: [taken('x'), taken('y')] })).toMatchObject({ status: 409 });
  });

  test('a DO of migrated goods moves no stock', async () => {
    tables.delivery_orders![1]!.migrated_no_stock = true;
    expect(await confirmLorry()).toBeNull();
  });

  const failing = (error: { message: string; code: string }) => ({ from: (t: string) => {
    const q = (sb() as unknown as { from: (t: string) => Record<string, unknown> }).from(t);
    const failed: Row = { order: () => failed, range: () => Promise.resolve({ data: null, error }) };
    if (t === 'delivery_orders') q.not = () => failed;
    return q;
  } }) as unknown as Sb;

  test('a failed read is a 503, never "nothing is set aside"', async () => {
    expect(await savedDoLockRefusal(failing({ message: 'timeout', code: '57014' }), 1, 'LORRY-1')).toMatchObject({ status: 503, body: { error: 'stock_check_unavailable' } });
  });

  test('a database without the TMS columns holds nothing', async () => {
    expect(await savedDoLockRefusal(failing({ message: 'no column', code: '42703' }), 1, 'LORRY-1')).toBeNull();
  });
});
