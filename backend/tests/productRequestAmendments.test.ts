/* Product request amendment (ticket 2990-0080), through the real router with
   the fake-PostgREST harness of tests/productRequests.test.ts. */

import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { SEEDED_ITEM_GROUPS } from '../src/scm/lib/fake-item-groups';
import { productRequestAmendments } from '../src/scm/routes/product-request-amendments';

const CO = 1;
type Who = { id: number; name: string; perms: string[]; position: string; department: string };
const AMY: Who = { id: 31, name: 'Amy Tan', perms: ['scm.access'], position: 'Sales Executive', department: 'Sales Department' };
const BEN: Who = { id: 32, name: 'Ben Lee', perms: ['scm.access'], position: 'Sales Person', department: 'Sales Department' };
const PURCHASER: Who = { id: 9, name: 'Chong', perms: ['scm.product_request.approve'], position: 'Procurement/Purchasing', department: 'Operation Department' };
const PO_PURCHASER: Who = { ...PURCHASER, perms: ['scm.product_request.approve', 'scm.po_amendment.create'] };

function world(status: 'APPROVED' | 'PCO_ISSUED' | 'PO_ISSUED' | 'REQUESTED') {
  const sb = fakeSb({
    companies: [{ id: CO, code: 'HC' }],
    acc_item_groups: SEEDED_ITEM_GROUPS(),
    mfg_products: [
      { id: 'mfg-1', company_id: CO, code: '5530-3S', name: 'SOFA 5530 3 SEATER', category: 'SOFA', status: 'ACTIVE', model_id: 'model-5530', base_model: '5530' },
      { id: 'mfg-2', company_id: CO, code: '5530-2S', name: 'SOFA 5530 2 SEATER', category: 'SOFA', status: 'ACTIVE', model_id: 'model-5530', base_model: '5530' },
    ],
    product_requests: [{
      id: 'pr-1', company_id: CO, request_no: 'HC-PDR-2612-001', status, requested_by: AMY.id, request_type: 'REPACK',
      pco_id: status === 'PCO_ISSUED' ? 'pco-1' : null, po_id: status === 'PO_ISSUED' ? 'po-1' : null,
    }],
    product_request_lines: [
      { id: 'l-1', company_id: CO, request_id: 'pr-1', line_no: 1, item_code: '5530-3S', category: 'SOFA', qty: 2, unit_price_sen: 100000, remarks: null },
      { id: 'l-2', company_id: CO, request_id: 'pr-1', line_no: 2, item_code: '5530-2S', category: 'SOFA', qty: 1, unit_price_sen: 80000, remarks: null },
    ],
    product_request_amendments: [],
    purchase_consignment_orders: [{ id: 'pco-1', company_id: CO, pc_number: 'HC-PCO-2612-001', purchase_location_id: 'wh-kl', status: 'SUBMITTED', subtotal_sen: 280000, total_sen: 280000 }],
    purchase_consignment_order_items: [
      { id: 'pi-1', company_id: CO, purchase_consignment_order_id: 'pco-1', item_code: '5530-3S', qty: 2, unit_price_sen: 100000, discount_sen: 0, line_total_sen: 200000, created_at: '2026-12-01T00:00:00Z' },
      { id: 'pi-2', company_id: CO, purchase_consignment_order_id: 'pco-1', item_code: '5530-2S', qty: 1, unit_price_sen: 80000, discount_sen: 0, line_total_sen: 80000, created_at: '2026-12-01T00:00:01Z' },
    ],
    purchase_consignment_receives: [],
    purchase_consignment_receive_items: [],
    purchase_orders: [{ id: 'po-1', company_id: CO, po_number: 'HC-PO-2612-001', status: 'SUBMITTED', supplier_id: 'sup-1', expected_at: null, notes: null }],
    purchase_order_items: [
      { id: 'oi-1', company_id: CO, purchase_order_id: 'po-1', line_no: 1, item_code: '5530-3S', qty: 2, unit_price_sen: 100000 },
      { id: 'oi-2', company_id: CO, purchase_order_id: 'po-1', line_no: 2, item_code: '5530-2S', qty: 1, unit_price_sen: 80000 },
    ],
    po_amendments: [],
    po_amendment_lines: [],
    staff: [],
    entity_audit_log: [],
  });
  sb.rpcHandlers.entity_audit_writable = () => true;
  return sb;
}

function as(sb: ReturnType<typeof world>, who: Who) {
  const app = new Hono();
  app.onError((e, c) => c.json({ error: 'thrown', message: String((e as Error).stack ?? e) }, 500));
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID } as never);
    c.set('houzsUser' as never, {
      id: who.id, name: who.name, permissions_set: new Set(who.perms), position_name: who.position, department_name: who.department,
    } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    c.set('companies' as never, [{ id: CO, code: 'HC' }] as never);
    c.set('companyCode' as never, 'HC' as never);
    await next();
  });
  app.route('/amendments', productRequestAmendments);
  return async (path: string, method = 'GET', body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, {});
    return { status: res.status, body: (await res.json()) as Row };
  };
}

const KEEP_2 = { id: 'l-2', qty: 1, unitPriceSen: 80000 };
const RAISE_QTY_3 = { requestId: 'pr-1', reason: 'Customer wants 3', lines: [{ id: 'l-1', qty: 3, unitPriceSen: 100000 }, KEEP_2] };

async function raised(status: 'APPROVED' | 'PCO_ISSUED' | 'PO_ISSUED', body: unknown = RAISE_QTY_3) {
  const sb = world(status);
  const res = await as(sb, AMY)('/amendments', 'POST', body);
  expect(res.status).toBe(201);
  return { sb, id: String(res.body.amendment.id) };
}

describe('raising an amendment', () => {
  test('the requester raises one on an approved request; numbered /A1; a second waits for the first', async () => {
    const { sb } = await raised('APPROVED');
    expect(sb.tables.product_request_amendments[0]).toMatchObject({ amendment_no: 'HC-PDR-2612-001/A1', status: 'REQUESTED', requested_by: AMY.id });
    const again = await as(sb, AMY)('/amendments', 'POST', RAISE_QTY_3);
    expect(again).toMatchObject({ status: 409, body: { error: 'amendment_already_open' } });
  });

  test('a request still waiting for approval is edited, not amended', async () => {
    const res = await as(world('REQUESTED'), AMY)('/amendments', 'POST', RAISE_QTY_3);
    expect(res).toMatchObject({ status: 409, body: { error: 'request_not_amendable' } });
  });

  test('another salesperson cannot amend Amy\'s request', async () => {
    const res = await as(world('APPROVED'), BEN)('/amendments', 'POST', RAISE_QTY_3);
    expect(res.status).toBe(404);
  });

  test('nothing changed is refused', async () => {
    const res = await as(world('APPROVED'), AMY)('/amendments', 'POST', { requestId: 'pr-1', lines: [{ id: 'l-1', qty: 2, unitPriceSen: 100000 }, KEEP_2] });
    expect(res).toMatchObject({ status: 400, body: { error: 'amendment_empty' } });
  });
});

describe('approving', () => {
  test('approved request: only the request lines change', async () => {
    const { sb, id } = await raised('APPROVED');
    const res = await as(sb, PURCHASER)(`/amendments/${id}/approve`, 'PATCH');
    expect(res.status).toBe(200);
    expect(sb.tables.product_request_lines.find((l) => l.id === 'l-1')?.qty).toBe(3);
    expect(sb.tables.product_request_amendments[0]).toMatchObject({ status: 'APPROVED', decided_by: 'Chong' });
  });

  test('PC Order issued: the PC Order line follows, an added line is added, totals recomputed', async () => {
    const { sb, id } = await raised('PCO_ISSUED', { requestId: 'pr-1', lines: [{ id: 'l-1', qty: 3, unitPriceSen: 100000 }, KEEP_2, { itemCode: '5530-2S', qty: 4, unitPriceSen: 70000 }] });
    const res = await as(sb, PURCHASER)(`/amendments/${id}/approve`, 'PATCH');
    expect(res.status).toBe(200);
    const items = sb.tables.purchase_consignment_order_items;
    expect(items.find((i) => i.id === 'pi-1')).toMatchObject({ qty: 3, line_total_sen: 300000 });
    expect(items.filter((i) => i.item_code === '5530-2S').map((i) => i.qty).sort()).toEqual([1, 4]);
    expect(sb.tables.purchase_consignment_orders[0].total_sen).toBe(660000);
    expect(sb.tables.product_request_lines.find((l) => l.line_no === 3)).toMatchObject({ item_code: '5530-2S', qty: 4 });
  });

  test('PC Order already received: refused, the amendment waits again, nothing changed', async () => {
    const { sb, id } = await raised('PCO_ISSUED');
    sb.tables.purchase_consignment_receives.push({ id: 'rcv-1', company_id: CO, purchase_consignment_order_id: 'pco-1', status: 'POSTED' });
    const res = await as(sb, PURCHASER)(`/amendments/${id}/approve`, 'PATCH');
    expect(res).toMatchObject({ status: 409, body: { error: 'pco_has_downstream' } });
    expect(sb.tables.product_request_amendments[0].status).toBe('REQUESTED');
    expect(sb.tables.product_request_lines.find((l) => l.id === 'l-1')?.qty).toBe(2);
    expect(sb.tables.purchase_consignment_order_items.find((i) => i.id === 'pi-1')?.qty).toBe(2);
  });

  test('PO issued: a PO amendment is raised and named on the amendment', async () => {
    const { sb, id } = await raised('PO_ISSUED');
    const res = await as(sb, PO_PURCHASER)(`/amendments/${id}/approve`, 'PATCH');
    expect(res).toMatchObject({ status: 200, body: { poAmendmentNo: 'HC-PO-2612-001/A1' } });
    expect(sb.tables.po_amendments[0]).toMatchObject({ po_id: 'po-1', status: 'REQUESTED' });
    expect(sb.tables.product_request_amendments[0]).toMatchObject({ status: 'APPROVED', po_amendment_no: 'HC-PO-2612-001/A1' });
  });

  test('PO issued but the approver may not raise a PO amendment: refused, the amendment waits again', async () => {
    const { sb, id } = await raised('PO_ISSUED');
    const res = await as(sb, PURCHASER)(`/amendments/${id}/approve`, 'PATCH');
    expect(res).toMatchObject({ status: 409, body: { error: 'po_amendment_create_forbidden' } });
    expect(sb.tables.product_request_amendments[0].status).toBe('REQUESTED');
    expect(sb.tables.po_amendments).toHaveLength(0);
  });

  test('the requester cannot approve their own amendment', async () => {
    const { sb, id } = await raised('APPROVED');
    expect((await as(sb, AMY)(`/amendments/${id}/approve`, 'PATCH')).status).toBe(403);
  });
});

describe('rejecting and withdrawing', () => {
  test('a rejection needs a reason and leaves the request as it was', async () => {
    const { sb, id } = await raised('APPROVED');
    expect((await as(sb, PURCHASER)(`/amendments/${id}/reject`, 'PATCH', {})).status).toBe(400);
    const res = await as(sb, PURCHASER)(`/amendments/${id}/reject`, 'PATCH', { note: 'Supplier is full' });
    expect(res.status).toBe(200);
    expect(sb.tables.product_request_amendments[0]).toMatchObject({ status: 'REJECTED', decision_note: 'Supplier is full' });
    expect(sb.tables.product_request_lines.find((l) => l.id === 'l-1')?.qty).toBe(2);
  });

  test('the requester withdraws; then a new amendment is /A2', async () => {
    const { sb, id } = await raised('APPROVED');
    expect((await as(sb, AMY)(`/amendments/${id}/withdraw`, 'PATCH')).status).toBe(200);
    const next = await as(sb, AMY)('/amendments', 'POST', RAISE_QTY_3);
    expect(next.body.amendment.amendment_no).toBe('HC-PDR-2612-001/A2');
  });

  test('the list shows a request\'s amendments to its requester', async () => {
    const { sb } = await raised('APPROVED');
    const res = await as(sb, AMY)('/amendments?requestId=pr-1');
    expect(res.body.amendments).toHaveLength(1);
  });
});

describe('approving when a PC Order write fails part-way', () => {
  test('the earlier writes on the PC Order are undone and the amendment waits again', async () => {
    const { sb, id } = await raised('PCO_ISSUED', { requestId: 'pr-1', lines: [{ id: 'l-1', qty: 3, unitPriceSen: 100000 }, { id: 'l-2', qty: 2, unitPriceSen: 80000 }, { itemCode: '5530-2S', qty: 4, unitPriceSen: 70000 }] });
    const from = sb.from.bind(sb);
    let updates = 0;
    (sb as unknown as { from: (t: string) => unknown }).from = (table: string) => {
      const q = from(table) as { update: (v: Row) => unknown };
      if (table !== 'purchase_consignment_order_items') return q;
      const update = q.update.bind(q);
      q.update = (values: Row) => {
        updates += 1;
        if (updates !== 2) return update(values);
        const failed: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => ok({ error: { message: 'simulated write failure' } }) };
        failed.eq = () => failed;
        return failed;
      };
      return q;
    };
    const res = await as(sb, PURCHASER)(`/amendments/${id}/approve`, 'PATCH');
    expect(res).toMatchObject({ status: 409, body: { error: 'save_failed' } });
    expect(sb.tables.product_request_amendments[0].status).toBe('REQUESTED');
    expect(sb.tables.purchase_consignment_order_items.find((i) => i.id === 'pi-1')).toMatchObject({ qty: 2, line_total_sen: 200000 });
    expect(sb.tables.purchase_consignment_order_items.filter((i) => i.item_code === '5530-2S').map((i) => i.qty)).toEqual([1]);
    expect(sb.tables.product_request_lines.find((l) => l.id === 'l-1')?.qty).toBe(2);
  });
});
