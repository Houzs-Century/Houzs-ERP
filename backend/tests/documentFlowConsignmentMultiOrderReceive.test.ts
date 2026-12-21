import { describe, expect, test } from 'vitest';
import { Hono } from 'hono';
import { documentFlow } from '../src/scm/routes/document-flow';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { makeFakePostgrest, type Row } from './fakePostgrest';

/* Owner 2026-12-05: 2990-PCO-2610-001 (RECEIVED) showed only itself on the
   Relationship Map. Its lines were received on 2990-PCR-2611-004, whose header
   names the OTHER order on that receipt (2990-PCO-2610-003); the map looked
   receives up by the header only. */

const CO = 2;
const OTHER = 1;

function harness(tables: Record<string, Row[]>) {
  const db = makeFakePostgrest(tables, []);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, db as never);
    c.set('companyId' as never, CO as never);
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID } as never);
    c.set('houzsUser' as never, { name: 'T', permissions_set: new Set<string>() } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    await next();
  });
  app.route('/document-flow', documentFlow);
  return app;
}

type Flow = { nodes: Array<{ key: string; label: string; isAnchor: boolean }>; edges: Array<{ from: string; to: string; kind: string }>; degraded: string[] };
const flow = async (app: Hono, p: string) => (await app.request(p)).json() as Promise<Flow>;
const hasEdge = (f: Flow, from: string, to: string) => f.edges.some((e) => e.from === from && e.to === to);
const labels = (f: Flow) => f.nodes.map((n) => n.label).sort();

function family(): Record<string, Row[]> {
  return {
    purchase_consignment_orders: [
      { id: 'pco-1', company_id: CO, pc_number: '2990-PCO-2610-001', status: 'RECEIVED' },
      { id: 'pco-3', company_id: CO, pc_number: '2990-PCO-2610-003', status: 'RECEIVED' },
      { id: 'pco-x', company_id: OTHER, pc_number: 'HC-PCO-2610-001', status: 'RECEIVED' },
    ],
    purchase_consignment_order_items: [
      { id: 'i-1a', company_id: CO, purchase_consignment_order_id: 'pco-1', qty: 1 },
      { id: 'i-1b', company_id: CO, purchase_consignment_order_id: 'pco-1', qty: 1 },
      { id: 'i-3a', company_id: CO, purchase_consignment_order_id: 'pco-3', qty: 2 },
      { id: 'i-xa', company_id: OTHER, purchase_consignment_order_id: 'pco-x', qty: 1 },
    ],
    purchase_consignment_receives: [
      { id: 'pcr-4', company_id: CO, receive_number: '2990-PCR-2611-004', status: 'POSTED', purchase_consignment_order_id: 'pco-3' },
      { id: 'pcr-x', company_id: OTHER, receive_number: 'HC-PCR-2611-001', status: 'POSTED', purchase_consignment_order_id: 'pco-x' },
    ],
    purchase_consignment_receive_items: [
      { id: 'ri-1a', company_id: CO, pc_receive_id: 'pcr-4', pc_order_item_id: 'i-1a', qty_accepted: 1 },
      { id: 'ri-1b', company_id: CO, pc_receive_id: 'pcr-4', pc_order_item_id: 'i-1b', qty_accepted: 1 },
      { id: 'ri-3a', company_id: CO, pc_receive_id: 'pcr-4', pc_order_item_id: 'i-3a', qty_accepted: 1 },
      // another company's receive pointing at our line must never be drawn
      { id: 'ri-xa', company_id: OTHER, pc_receive_id: 'pcr-x', pc_order_item_id: 'i-1a', qty_accepted: 1 },
    ],
    purchase_consignment_returns: [
      { id: 'pcrn-1', company_id: CO, return_number: '2990-PCRN-2611-001', status: 'POSTED', pc_receive_id: 'pcr-4', pc_order_id: 'pco-1' },
    ],
    purchase_consignment_return_items: [
      { id: 'rti-1', company_id: CO, purchase_consignment_return_id: 'pcrn-1', pc_receive_item_id: 'ri-1a', qty_returned: 1 },
    ],
  };
}

describe('PC Order map: a receive reaches every PC Order whose LINES it took', () => {
  test('PCO anchor: receive whose header names another order is still drawn, with both orders as roots', async () => {
    const f = await flow(harness(family()), '/document-flow/pco/pco-1');
    expect(labels(f)).toEqual(['2990-PCO-2610-001', '2990-PCO-2610-003', '2990-PCR-2611-004', '2990-PCRN-2611-001']);
    expect(hasEdge(f, 'pco:pco-1', 'pcr:pcr-4')).toBe(true);
    expect(f.edges.find((e) => e.from === 'pco:pco-1' && e.to === 'pcr:pcr-4')?.kind).toBe('full');
    expect(f.edges.find((e) => e.from === 'pco:pco-3' && e.to === 'pcr:pcr-4')?.kind).toBe('partial');
    expect(hasEdge(f, 'pcr:pcr-4', 'pcrn:pcrn-1')).toBe(true);
    expect(f.nodes.find((n) => n.isAnchor)?.label).toBe('2990-PCO-2610-001');
    expect(f.degraded).toEqual([]);
  });

  test('another company\'s rows never appear', async () => {
    const f = await flow(harness(family()), '/document-flow/pco/pco-1');
    expect(labels(f).some((l) => l.startsWith('HC-'))).toBe(false);
  });

  test('PCR anchor: both orders it took lines from are roots', async () => {
    const f = await flow(harness(family()), '/document-flow/pcr/pcr-4');
    expect(hasEdge(f, 'pco:pco-1', 'pcr:pcr-4')).toBe(true);
    expect(hasEdge(f, 'pco:pco-3', 'pcr:pcr-4')).toBe(true);
    expect(f.nodes.find((n) => n.isAnchor)?.label).toBe('2990-PCR-2611-004');
  });

  test('PC Return anchor reaches its receive and orders', async () => {
    const f = await flow(harness(family()), '/document-flow/pcrn/pcrn-1');
    expect(hasEdge(f, 'pcr:pcr-4', 'pcrn:pcrn-1')).toBe(true);
    expect(hasEdge(f, 'pco:pco-1', 'pcr:pcr-4')).toBe(true);
  });

  test('a PC Order owned by another company collapses to the bare anchor', async () => {
    const f = await flow(harness(family()), '/document-flow/pco/pco-x');
    expect(f.nodes.map((n) => n.key)).toEqual(['pco:pco-x']);
    expect(f.nodes[0]?.label).toBe('pco-x');
    expect(f.edges).toEqual([]);
  });

  test('a receive linked to no PC Order still shows its number, not its uuid', async () => {
    const t = family();
    t.purchase_consignment_receives!.push({ id: 'pcr-loose', company_id: CO, receive_number: '2990-PCR-2606-003', status: 'POSTED', purchase_consignment_order_id: null });
    const f = await flow(harness(t), '/document-flow/pcr/pcr-loose');
    expect(f.nodes).toHaveLength(1);
    expect(f.nodes[0]?.label).toBe('2990-PCR-2606-003');
  });

  describe('owner 2026-12-16: a PC Return whose header names no receive is found through its lines', () => {
    function lineOnly(): Record<string, Row[]> {
      const t = family();
      t.purchase_consignment_receives!.push({ id: 'pcr-5', company_id: CO, receive_number: '2990-PCR-2611-005', status: 'POSTED', purchase_consignment_order_id: 'pco-3' });
      t.purchase_consignment_receive_items!.push({ id: 'ri-3b', company_id: CO, pc_receive_id: 'pcr-5', pc_order_item_id: 'i-3a', qty_accepted: 1 });
      t.purchase_consignment_returns!.push(
        { id: 'pcrn-5', company_id: CO, return_number: '2990-PCT-2612-005', status: 'POSTED', pc_receive_id: null, pc_order_id: null },
        { id: 'pcrn-x', company_id: OTHER, return_number: 'HC-PCT-2612-001', status: 'POSTED', pc_receive_id: null, pc_order_id: null },
      );
      t.purchase_consignment_return_items!.push(
        { id: 'rti-5a', company_id: CO, purchase_consignment_return_id: 'pcrn-5', pc_receive_item_id: 'ri-1b', qty_returned: 1 },
        { id: 'rti-5b', company_id: CO, purchase_consignment_return_id: 'pcrn-5', pc_receive_item_id: 'ri-3b', qty_returned: 1 },
        { id: 'rti-xa', company_id: OTHER, purchase_consignment_return_id: 'pcrn-x', pc_receive_item_id: 'ri-1b', qty_returned: 1 },
      );
      return t;
    }

    test('PCR anchor draws the return', async () => {
      const f = await flow(harness(lineOnly()), '/document-flow/pcr/pcr-4');
      expect(hasEdge(f, 'pcr:pcr-4', 'pcrn:pcrn-5')).toBe(true);
      expect(f.nodes.find((n) => n.key === 'pcrn:pcrn-5')?.label).toBe('2990-PCT-2612-005');
      expect(labels(f).some((l) => l.startsWith('HC-'))).toBe(false);
    });

    test('PCO anchor draws the return under every receive its lines came from', async () => {
      const f = await flow(harness(lineOnly()), '/document-flow/pco/pco-3');
      expect(hasEdge(f, 'pcr:pcr-4', 'pcrn:pcrn-5')).toBe(true);
      expect(hasEdge(f, 'pcr:pcr-5', 'pcrn:pcrn-5')).toBe(true);
      expect(f.edges.some((e) => e.to === 'pcrn:pcrn-5' && e.from.startsWith('pco:'))).toBe(false);
    });

    test('PC Return anchor reaches its receives and orders', async () => {
      const f = await flow(harness(lineOnly()), '/document-flow/pcrn/pcrn-5');
      expect(f.nodes.find((n) => n.isAnchor)?.label).toBe('2990-PCT-2612-005');
      expect(hasEdge(f, 'pcr:pcr-4', 'pcrn:pcrn-5')).toBe(true);
      expect(hasEdge(f, 'pcr:pcr-5', 'pcrn:pcrn-5')).toBe(true);
      expect(hasEdge(f, 'pco:pco-1', 'pcr:pcr-4')).toBe(true);
    });

    test('another company\'s line-only return collapses to the bare anchor', async () => {
      const f = await flow(harness(lineOnly()), '/document-flow/pcrn/pcrn-x');
      expect(f.nodes.map((n) => n.key)).toEqual(['pcrn:pcrn-x']);
      expect(f.edges).toEqual([]);
    });
  });

  test('single-order receive by header only (no line link) still draws its edge', async () => {
    const t = family();
    t.purchase_consignment_receive_items = [];
    t.purchase_consignment_returns = [];
    const f = await flow(harness(t), '/document-flow/pco/pco-3');
    expect(hasEdge(f, 'pco:pco-3', 'pcr:pcr-4')).toBe(true);
  });
});
