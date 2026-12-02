
import { describe, expect, it } from 'vitest';
import type { FlowNode } from '../../vendor/scm/lib/flow-queries';
import { buildPoChainNodes, parsePoNoteSos } from './po-relationship-map';

const node = (type: FlowNode['type'], id: string, label: string): FlowNode => ({
  key: `${type}:${id}`,
  type,
  id,
  label,
  status: null,
  isAnchor: false,
});

const header = { id: 'po-1', po_number: 'PO-1' };
const openAll = { canOpenSo: true, canOpenGrn: true, canOpenPi: true, canOpenPr: true };

const cell = (nodes: ReturnType<typeof buildPoChainNodes>, type: string) =>
  nodes.find((n) => n.type === type)!;

describe('buildPoChainNodes', () => {
  it('renders the 5-node purchase chain with the PO current', () => {
    const nodes = buildPoChainNodes(
      header,
      ['SO-1'],
      [node('grn', 'g1', 'GRN-1')],
      [node('pi', 'i1', 'PINV-1')],
      [],
      openAll,
    );
    expect(nodes.map((n) => n.type)).toEqual([
      'Sales Order', 'Purchase Order', 'GRN', 'Purchase Invoice', 'Purchase Return',
    ]);
    expect(cell(nodes, 'Purchase Order').state).toBe('current');
    expect(cell(nodes, 'Purchase Order').doc).toBe('PO-1');
    expect(cell(nodes, 'Sales Order').doc).toBe('SO-1');
    expect(cell(nodes, 'Sales Order').meta).toBe('Raised for — tap to open');
    expect(cell(nodes, 'GRN').doc).toBe('GRN-1');
    expect(cell(nodes, 'Purchase Invoice').doc).toBe('PINV-1');
    expect(cell(nodes, 'Purchase Return').state).toBe('pending');
    expect(cell(nodes, 'Purchase Return').doc).toBe('None');
  });

  it('reads a stock buy (no source SO) honestly', () => {
    const nodes = buildPoChainNodes(header, [], [], [], [], openAll);
    const so = cell(nodes, 'Sales Order');
    expect(so.state).toBe('pending');
    expect(so.doc).toBe('Not linked');
    expect(so.meta).toBe('Stock buy — no source SO');
    expect(cell(nodes, 'GRN').doc).toBe('Not created');
    expect(cell(nodes, 'GRN').meta).toBe('On supplier delivery');
    expect(cell(nodes, 'Purchase Invoice').meta).toBe('On supplier billing');
  });

  it('collapses several docs to a count and labels access gates', () => {
    const nodes = buildPoChainNodes(
      header,
      ['SO-1', 'SO-2'],
      [node('grn', 'g1', 'GRN-1'), node('grn', 'g2', 'GRN-2')],
      [],
      [],
      { ...openAll, canOpenSo: false, canOpenGrn: false },
    );
    expect(cell(nodes, 'Sales Order').doc).toBe('2 sales orders');
    expect(cell(nodes, 'Sales Order').meta).toBe('Sales document');
    expect(cell(nodes, 'GRN').doc).toBe('2 GRNs');
    expect(cell(nodes, 'GRN').meta).toBe('Procurement document');
  });

  it('paints a Purchase Return from the graph', () => {
    const nodes = buildPoChainNodes(
      header, [], [node('grn', 'g1', 'GRN-1')], [], [node('pr', 'r1', 'PRET-1')], openAll,
    );
    expect(cell(nodes, 'Purchase Return').state).toBe('done');
    expect(cell(nodes, 'Purchase Return').doc).toBe('PRET-1');
    expect(cell(nodes, 'Purchase Return').meta).toBe('Tap to open');
  });

  /* Owner 2026-11-19: where MRP sends the goods NOW leads the slot; the order the
     PO was raised for is the reference ("a PO is a PO"). */
  it("MRP's order leads the slot and paints it done, even on a stock buy", () => {
    const nodes = buildPoChainNodes(header, [], [], [], [], openAll, ['SO-9']);
    const so = cell(nodes, 'Sales Order');
    expect(so.doc).toBe('SO-9');
    expect(so.state).toBe('done');
    expect(so.float).toBe(false);
    expect(so.actionable).toBe(true);
    expect(so.meta).toBe('Assigned by MRP — tap');
  });

  it("MRP gave the PO to another order: MRP's order shows, the raise-link is named as reference", () => {
    const nodes = buildPoChainNodes(header, ['HC-SO-003726'], [], [], [], openAll, ['HC-SO-012294']);
    const so = cell(nodes, 'Sales Order');
    expect(so.doc).toBe('HC-SO-012294');
    expect(so.meta).toBe('Assigned by MRP · raised for HC-SO-003726 — tap');
  });

  it('MRP agrees with the raise-link: one order, no reference note', () => {
    const nodes = buildPoChainNodes(header, ['SO-1'], [], [], [], openAll, ['SO-1']);
    const so = cell(nodes, 'Sales Order');
    expect(so.doc).toBe('SO-1');
    expect(so.meta).toBe('Assigned by MRP — tap');
  });

  it('no MRP pairing keeps the raise-link shape', () => {
    const nodes = buildPoChainNodes(header, [], [], [], [], openAll);
    const so = cell(nodes, 'Sales Order');
    expect(so.doc).toBe('Not linked');
    expect(so.float).toBe(false);
    expect(so.actionable).toBe(false);
  });
});

describe('parsePoNoteSos (the pre-MRP "From SOs: …" fallback)', () => {
  it('extracts the doc numbers the note records', () => {
    expect(parsePoNoteSos('From SOs: 2990-SO-2607-016')).toEqual(['2990-SO-2607-016']);
    expect(parsePoNoteSos('From SO: SO-2606-033, SO-2606-034')).toEqual([
      'SO-2606-033', 'SO-2606-034',
    ]);
  });

  it('dedupes and trims tokens', () => {
    expect(parsePoNoteSos('From SOs: SO-1 , SO-1, SO-2')).toEqual(['SO-1', 'SO-2']);
  });

  it('returns [] for a plain free-text note or no note', () => {
    expect(parsePoNoteSos('urgent — call the supplier first')).toEqual([]);
    expect(parsePoNoteSos('')).toEqual([]);
    expect(parsePoNoteSos(null)).toEqual([]);
    expect(parsePoNoteSos(undefined)).toEqual([]);
  });
});

describe('buildPoChainNodes — where the goods are now (owner 2026-12-01)', () => {
  it('the SO a DO took the goods for leads the slot, naming the DO, with the bought-for SO as a reference', () => {
    const nodes = buildPoChainNodes(header, ['2990-SO-2606-001'], [], [], [], openAll, [], {
      sos: ['2990-SO-2610-042'], dos: ['2990-DO-2611-008'],
    });
    const so = cell(nodes, 'Sales Order');
    expect(so.doc).toBe('2990-SO-2610-042');
    expect(so.meta).toBe('Goods shipped on 2990-DO-2611-008 · raised for 2990-SO-2606-001 — tap');
    expect(so.state).toBe('done');
  });

  it('held on the shelf for an order -> "Stock held for it"', () => {
    const nodes = buildPoChainNodes(header, [], [], [], [], openAll, [], { sos: ['SO-C'], dos: [] });
    expect(cell(nodes, 'Sales Order').doc).toBe('SO-C');
    expect(cell(nodes, 'Sales Order').meta).toBe('Stock held for it — tap');
  });
});
