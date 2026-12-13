import { describe, expect, test } from 'vitest';
import { chainOf, buildConsignmentChainNodes } from './consignment-relationship-map';
import type { FlowNode, FlowEdge } from '../../vendor/scm/lib/flow-queries';

const n = (type: FlowNode['type'], id: string, label: string): FlowNode => ({ key: `${type}:${id}`, type, id, label, status: 'POSTED', isAnchor: false });

describe('consignment relationship map', () => {
  const nodes = [n('pco', 'a', '2990-PCO-2610-001'), n('pco', 'b', '2990-PCO-2610-003'), n('pcr', 'r', '2990-PCR-2611-004')];
  const edges: FlowEdge[] = [{ from: 'pco:a', to: 'pcr:r', kind: 'full' }, { from: 'pco:b', to: 'pcr:r', kind: 'full' }];

  test('a PC Order sees its receive, not the sibling order on the same receive', () => {
    expect(chainOf('pco:a', nodes, edges).map((x) => x.label)).toEqual(['2990-PCO-2610-001', '2990-PCR-2611-004']);
  });

  test('a receive sees both orders it took lines from', () => {
    const linked = chainOf('pcr:r', nodes, edges);
    const cards = buildConsignmentChainNodes('pcr', '2990-PCR-2611-004', linked, () => true);
    expect(cards.map((c) => [c.type, c.doc, c.state])).toEqual([
      ['PC Order', '2 PC orders', 'done'],
      ['PC Receive', '2990-PCR-2611-004', 'current'],
      ['PC Return', 'None', 'pending'],
    ]);
  });

  test('the sales chain is the Sales Order it is a loaner for, then Order, Note, Return', () => {
    const cards = buildConsignmentChainNodes('cdo', 'CN-1', [], () => true);
    expect(cards.map((c) => c.type)).toEqual(['Loaner for Sales Order', 'Consignment Order', 'Consignment Note', 'Consignment Return']);
  });

  test('a Consignment Note linked to an SO line shows that SO (loaner edge, owner 2026-12-07)', () => {
    const graph = [n('so', 'HC-SO-1', 'HC-SO-1'), n('cdo', 'cn', 'HC-CN-1')];
    const linked = chainOf('cdo:cn', graph, [{ from: 'so:HC-SO-1', to: 'cdo:cn', kind: 'full', linkage: 'loaner' }]);
    const cards = buildConsignmentChainNodes('cdo', 'HC-CN-1', linked, () => true);
    expect(cards[0]).toMatchObject({ type: 'Loaner for Sales Order', doc: 'HC-SO-1', state: 'done' });
  });
});
