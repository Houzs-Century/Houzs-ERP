import { beforeEach, describe, expect, test } from 'vitest';
import { fakeSb } from '../src/scm/lib/fake-postgrest';
import { LOAN_WAREHOUSE_TYPE } from '../src/scm/lib/loan-warehouse';
import { postageLockRefusal, postageLockRefusals, savedDoLockRefusal, shippedDoLockRefusal, soLineEditLockRefusal } from '../src/scm/lib/postage-goods-lock';

type Row = Record<string, unknown>;
type Sb = Parameters<typeof postageLockRefusal>[0];
const tables: Record<string, Row[]> = {};
const sb = () => fakeSb(tables, {}, [], [], null) as unknown as Sb;

const order = (id: string, over: Row): Row => ({ id, do_number: id, company_id: 1, status: 'DRAFT', delivery_type: 'LORRY', so_doc_no: null, warehouse_id: 'W1', migrated_no_stock: false, courier_order_ref: null, courier_status: null, ...over });
const line = (doId: string, soItemId: string, qty: number, over: Row = {}): Row => ({ id: `${doId}-${soItemId}`, delivery_order_id: doId, company_id: 1, so_item_id: soItemId, item_code: 'PILLOW', item_group: 'accessory', description: 'Pillow', qty, ...over });
const soLine = (id: string, doc: string, qty: number, over: Row = {}): Row => ({ id, doc_no: doc, company_id: 1, item_code: 'PILLOW', item_group: 'accessory', qty, cancelled: false, warehouse_id: 'W1', line_no: 1, ...over });
const onHand = (qty: number) => { tables.inventory_balances = [{ company_id: 1, warehouse_id: 'W1', item_code: 'PILLOW', variant_key: '', qty }]; };
const confirmLorry = () => savedDoLockRefusal(sb(), 1, 'LORRY-1');
const HELD = { status: 409, body: { error: 'held_for_postage', message: "1 Pillow set aside for postage: POST-1 is waiting for the courier's answer. Try again when that DO is confirmed or cancelled.", companyId: 1, item: 'Pillow', qty: 1, waitingDos: [{ id: 'POST-1', doNumber: 'POST-1' }] } };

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
    ['one whose courier order is cancelled holds nothing, though it keeps its ref', { courier_status: 'CANCELLED' }],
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

  test('many that wait: the message names two and stays short enough to be shown, the list names all', async () => {
    const many = Array.from({ length: 6 }, (_, i) => `HC-DO-2612-10${i}`);
    tables.delivery_orders = [...many.map((id) => order(id, { delivery_type: 'POSTAGE', courier_order_ref: id })), order('LORRY-1', {})];
    tables.delivery_order_items = [...many.map((id, i) => line(id, `P${i}`, 1, { description: 'Memory foam contour pillow with bamboo cover, king size, twin pack, white' })), line('LORRY-1', 'B', 1)];
    const refusal = await confirmLorry();
    expect(refusal!.body.message).toContain('HC-DO-2612-100, HC-DO-2612-101 and 4 more are waiting');
    expect(refusal!.body.message.length).toBeLessThan(200);
    expect(refusal!.body.waitingDos!.map((d) => d.doNumber)).toEqual(many);
  });

  test('a hundred deliveries are judged on one set of reads', async () => {
    const reads: string[] = [];
    const counted = { from: (t: string) => { reads.push(t); return (sb() as unknown as { from: (t: string) => unknown }).from(t); } } as unknown as Sb;
    const takings = Array.from({ length: 100 }, (_, i) => ({ doId: `D${i}`, warehouseId: i === 0 ? 'W2' : 'W1', lines: [{ lineRef: `L${i}`, soItemId: null, itemCode: 'PILLOW', itemGroup: 'accessory', qty: 1 }] }));
    const answers = await postageLockRefusals(counted, 1, takings);
    expect(answers[0]).toBeNull();
    expect(answers.slice(1).every((a) => a?.status === 409)).toBe(true);
    expect(reads.length).toBeLessThan(10);
  });

  describe('a DO that is saved', () => {
    const more = [{ lineRef: 'x', soItemId: null, itemCode: 'PILLOW', itemGroup: 'accessory', qty: 1 }];
    test.each<[string, Row, number | null]>([
      ['shipped: more units are refused', { status: 'LOADED' }, 409],
      ['still a draft: nothing moves', { status: 'DRAFT' }, null],
      ['migrated goods: nothing moves', { status: 'LOADED', migrated_no_stock: true }, null],
    ])('%s', async (_name, change, status) => {
      Object.assign(tables.delivery_orders![1]!, change);
      expect((await shippedDoLockRefusal(sb(), 1, 'LORRY-1', more))?.status ?? null).toBe(status);
    });

    const at = (warehouseId: string | null, qty: number, itemCode = 'PILLOW') => ({ itemCode, itemGroup: 'accessory', warehouseId, qty });
    test.each<[string, Row, ReturnType<typeof at>, ReturnType<typeof at>, number | null]>([
      ['another warehouse takes every unit from it', {}, at('W2', 1), at('W1', 1), 409],
      ['the warehouse of the DO counts when the line has none', {}, at('W2', 1), at(null, 1), 409],
      ['another warehouse with nothing set aside', {}, at('W1', 1), at('W2', 1), null],
      ['another item takes every unit', {}, at('W1', 1, 'BOLSTER'), at('W1', 1), 409],
      ['one unit more', {}, at('W1', 1), at('W1', 2), 409],
      ['one unit less', {}, at('W1', 2), at('W1', 1), null],
      ['writing the warehouse it already leaves from', {}, at(null, 1), at('W1', 1), null],
      ['clearing the warehouse it already leaves from', {}, at('W1', 1), at(null, 1), null],
      ['writing that warehouse and one unit more', {}, at(null, 1), at('W1', 2), 409],
      ['no change', {}, at('W1', 1), at('W1', 1), null],
      ['a draft moves nothing', { status: 'DRAFT' }, at('W2', 1), at('W1', 5), null],
    ])('an SO line edit: %s', async (_name, change, before, after, status) => {
      Object.assign(tables.delivery_orders![1]!, { status: 'LOADED', ...change });
      expect((await soLineEditLockRefusal(sb(), 1, 'LORRY-1', 'B', before, after))?.status ?? null).toBe(status);
    });

    const onLoan = (itemCode: string, qty: number) => {
      tables.warehouses = [{ id: 'LOAN', company_id: 1, code: 'LOAN', type: LOAN_WAREHOUSE_TYPE }];
      tables.consignment_delivery_orders = [{ id: 'CN', status: 'DELIVERED', company_id: 1 }];
      tables.consignment_delivery_order_items = [{ id: 'CNL', so_item_id: 'B', item_code: itemCode, qty, consignment_delivery_order_id: 'CN' }];
      tables.inventory_movements = [{ id: 'M', source_doc_id: 'CN', warehouse_id: 'LOAN', movement_type: 'IN', item_code: itemCode, qty }];
      tables.consignment_delivery_return_items = [];
      tables.consignment_delivery_returns = [];
    };

    test.each<[string, number, number | null]>([
      ['its shipped unit used the only one on loan: the extra one leaves the shelf', 1, 409],
      ['one more is still on loan: nothing leaves the shelf', 2, null],
    ])('one unit more on a DO line: %s', async (_name, lent, status) => {
      Object.assign(tables.delivery_orders![1]!, { status: 'LOADED' });
      Object.assign(tables.mfg_sales_order_items!.find((l) => l.id === 'B')!, { qty: 5 });
      onLoan('PILLOW', lent);
      expect((await shippedDoLockRefusal(sb(), 1, 'LORRY-1', [{ ...more[0]!, soItemId: 'B' }]))?.status ?? null).toBe(status);
    });

    test('an SO line changed to the item the customer already has on loan takes nothing', async () => {
      Object.assign(tables.delivery_orders![1]!, { status: 'LOADED' });
      Object.assign(tables.mfg_sales_order_items!.find((l) => l.id === 'B')!, { item_code: 'BOLSTER' });
      onLoan('PILLOW', 1);
      expect(await soLineEditLockRefusal(sb(), 1, 'LORRY-1', 'B', at('W1', 1, 'BOLSTER'), at('W1', 1))).toBeNull();
    });

    test.each<[string, number, number | null]>([
      ['every unit is on loan to the customer: nothing leaves the new warehouse', 2, null],
      ['one of the two is on loan: the other one leaves the new warehouse', 1, 409],
    ])('an SO line edit to another warehouse: %s', async (_name, lent, status) => {
      Object.assign(tables.delivery_orders![1]!, { status: 'LOADED' });
      Object.assign(tables.mfg_sales_order_items!.find((l) => l.id === 'B')!, { qty: 2, warehouse_id: 'W2' });
      onLoan('PILLOW', lent);
      expect((await soLineEditLockRefusal(sb(), 1, 'LORRY-1', 'B', at('W2', 2), at('W1', 2)))?.status ?? null).toBe(status);
    });
  });
});
