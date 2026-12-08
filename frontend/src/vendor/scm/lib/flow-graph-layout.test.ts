import { describe, expect, it } from 'vitest';
import { anchorPath, boxesOverlap, edgePath, GRAPH_BOX, layoutFlowGraph, rankNodes, type LaidEdge } from './flow-graph-layout';
import type { FlowEdge, FlowNode, FlowNodeType } from './flow-queries';

const n = (type: FlowNodeType, id: string, extra: Partial<FlowNode> = {}): FlowNode =>
  ({ key: `${type}:${id}`, type, id, label: id, status: null, isAnchor: false, ...extra });
const e = (from: string, to: string, linkage: FlowEdge['linkage'] = 'chain'): FlowEdge => ({ from, to, kind: 'full', linkage });

function bigGraph() {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  for (let s = 1; s <= 3; s++) nodes.push(n('so', `HC-SO-2612-00${s}`, s === 1 ? { isAnchor: true } : {}));
  for (let d = 1; d <= 14; d++) {
    const id = `HC-DO-2612-${String(d).padStart(3, '0')}`;
    nodes.push(n('do', id));
    edges.push(e(`so:HC-SO-2612-00${(d % 3) + 1}`, `do:${id}`));
    if (d % 5 === 0) edges.push(e(`so:HC-SO-2612-001`, `do:${id}`));
    nodes.push(n('si', `SI-${d}`));
    edges.push(e(`do:${id}`, `si:SI-${d}`));
  }
  for (let p = 1; p <= 4; p++) {
    nodes.push(n('po', `HC-PO-2612-${p}`));
    edges.push(e('so:HC-SO-2612-001', `po:HC-PO-2612-${p}`, 'provenance'));
    edges.push(e('so:HC-SO-2612-002', `po:HC-PO-2612-${p}`, 'provenance'));
  }
  nodes.push(n('grn', 'HC-GRN-2612-001'));
  nodes.push(n('grn', 'HC-GRN-2612-002', { status: 'CANCELLED' }));
  for (let p = 1; p <= 4; p++) edges.push(e(`po:HC-PO-2612-${p}`, 'grn:HC-GRN-2612-001'));
  edges.push(e('po:HC-PO-2612-1', 'grn:HC-GRN-2612-002'));
  nodes.push(n('st', 'HC-ST-2612-001'));
  nodes.push(n('sa', 'HC-SA-2612-269-001'));
  edges.push(e('grn:HC-GRN-2612-001', 'st:HC-ST-2612-001', 'lot'));
  edges.push(e('st:HC-ST-2612-001', 'do:HC-DO-2612-001', 'lot'));
  edges.push(e('sa:HC-SA-2612-269-001', 'do:HC-DO-2612-002', 'lot'));
  return { nodes, edges };
}

describe('rankNodes', () => {
  it('puts every node right of everything linking into it', () => {
    const { nodes, edges } = bigGraph();
    const rank = rankNodes(nodes.map((x) => x.key), edges);
    for (const ed of edges) expect(rank.get(ed.to)).toBeGreaterThan(rank.get(ed.from) as number);
  });

  it('survives a loop without hanging', () => {
    const rank = rankNodes(['a', 'b', 'c'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }]);
    expect(rank.get('a')).toBe(0);
    expect(rank.get('c')).toBe(2);
  });
});

describe('anchorPath', () => {
  it('holds ancestors and descendants of the anchor only', () => {
    const p = anchorPath('b', [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'x', to: 'c' }]);
    expect([...p].sort()).toEqual(['a', 'b', 'c']);
  });
});

describe('layoutFlowGraph on a large many-to-many graph', () => {
  it('keeps the anchor path open, folds the other 7 delivery orders of the column into one group, and draws no node twice', () => {
    const { nodes, edges } = bigGraph();
    const g = layoutFlowGraph({ nodes, edges, expanded: new Set(), groupOver: 6 });
    const groupLabels = g.items.flatMap((i) => (i.kind === 'group' ? [i.label] : []));
    const openDos = g.items.filter((i) => i.kind === 'doc' && i.type === 'do' && i.rank === 1);
    expect(openDos.map((i) => i.key).sort()).toEqual(['do:HC-DO-2612-003', 'do:HC-DO-2612-005', 'do:HC-DO-2612-006', 'do:HC-DO-2612-009', 'do:HC-DO-2612-010', 'do:HC-DO-2612-012']);
    expect(openDos.every((i) => i.onPath)).toBe(true);
    expect(groupLabels).toContain('7 Delivery Orders');
    const keys = g.items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('never overlaps two boxes, folded or expanded', () => {
    const { nodes, edges } = bigGraph();
    for (const expanded of [new Set<string>(), new Set(layoutFlowGraph({ nodes, edges, expanded: new Set(), groupOver: 6 }).items.filter((i) => i.kind === 'group').map((i) => i.key))]) {
      const g = layoutFlowGraph({ nodes, edges, expanded, groupOver: 6 });
      for (let i = 0; i < g.items.length; i++) {
        for (let j = i + 1; j < g.items.length; j++) expect(boxesOverlap(g.items[i], g.items[j])).toBe(false);
      }
      for (const it of g.items) {
        expect(it.x + GRAPH_BOX.nodeW).toBeLessThanOrEqual(g.width);
        expect(it.y + GRAPH_BOX.nodeH).toBeLessThanOrEqual(g.height);
        expect(it.x).toBeGreaterThanOrEqual(0);
        expect(it.y).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('expanding a group shows every member as its own node and keeps every link', () => {
    const { nodes, edges } = bigGraph();
    const folded = layoutFlowGraph({ nodes, edges, expanded: new Set(), groupOver: 6 });
    const all = new Set(folded.items.filter((i) => i.kind === 'group').map((i) => i.key));
    const open = layoutFlowGraph({ nodes, edges, expanded: all, groupOver: 6 });
    expect(open.items).toHaveLength(nodes.length);
    expect(open.edges).toHaveLength(edges.length);
  });

  it('keeps a multi-PO GRN and a multi-SO PO as single nodes with every link', () => {
    const { nodes, edges } = bigGraph();
    const g = layoutFlowGraph({ nodes, edges, expanded: new Set(), groupOver: 6 });
    expect(g.edges.filter((x) => x.to === 'grn:HC-GRN-2612-001')).toHaveLength(4);
    expect(g.edges.filter((x) => x.to === 'po:HC-PO-2612-1')).toHaveLength(2);
  });

  it('every link points right and starts and ends on a box edge', () => {
    const { nodes, edges } = bigGraph();
    const g = layoutFlowGraph({ nodes, edges, expanded: new Set(), groupOver: 6 });
    const byKey = new Map(g.items.map((i) => [i.key, i]));
    for (const ed of g.edges) {
      expect(ed.x2).toBeGreaterThan(ed.x1);
      expect(ed.x1).toBe((byKey.get(ed.from)?.x ?? -1) + GRAPH_BOX.nodeW);
      expect(ed.x2).toBe(byKey.get(ed.to)?.x);
    }
  });

  it('marks the anchor path, the cancelled GRN, and the anchor never folds', () => {
    const { nodes, edges } = bigGraph();
    const doAnchor = nodes.map((x) => (x.key === 'do:HC-DO-2612-007' ? { ...x, isAnchor: true } : { ...x, isAnchor: false }));
    const g = layoutFlowGraph({ nodes: doAnchor, edges, expanded: new Set(), groupOver: 6 });
    const anchor = g.items.find((i) => i.key === 'do:HC-DO-2612-007');
    expect(anchor?.kind).toBe('doc');
    expect(anchor?.onPath).toBe(true);
    expect(g.items.find((i) => i.key === 'si:SI-7')?.onPath ?? g.items.find((i) => i.kind === 'group' && i.type === 'si')?.onPath).toBe(true);
    expect(g.items.find((i) => i.key === 'grn:HC-GRN-2612-002')?.cancelled).toBe(true);
    expect(g.items.find((i) => i.key === 'po:HC-PO-2612-3')?.onPath).toBe(false);
  });

  it('lists what links into each node for the phone list', () => {
    const { nodes, edges } = bigGraph();
    const g = layoutFlowGraph({ nodes, edges, expanded: new Set(), groupOver: 6 });
    expect(g.items.find((i) => i.key === 'grn:HC-GRN-2612-001')?.from).toEqual(['HC-PO-2612-1', 'HC-PO-2612-2', 'HC-PO-2612-3', 'HC-PO-2612-4']);
    expect(g.ranks.flat()).toHaveLength(g.items.length);
  });

  it('an empty graph lays out to an empty canvas', () => {
    const g = layoutFlowGraph({ nodes: [], edges: [], expanded: new Set(), groupOver: 6 });
    expect(g.items).toEqual([]);
    expect(g.edges).toEqual([]);
  });
});

describe('layoutFlowGraph on a simple Sales Order chain', () => {
  const simple = () => ({
    nodes: [
      n('so', 'HC-SO-2612-010', { isAnchor: true }), n('po', 'HC-PO-2612-010'), n('grn', 'HC-GRN-2612-010'),
      n('do', 'HC-DO-2612-010'), n('si', 'HC-SI-2612-010'),
    ],
    edges: [
      e('so:HC-SO-2612-010', 'po:HC-PO-2612-010', 'provenance'),
      e('po:HC-PO-2612-010', 'grn:HC-GRN-2612-010'),
      e('grn:HC-GRN-2612-010', 'do:HC-DO-2612-010', 'lot'),
      e('so:HC-SO-2612-010', 'do:HC-DO-2612-010'),
      e('do:HC-DO-2612-010', 'si:HC-SI-2612-010'),
    ],
  });

  it('fits the 1,328 px a 1440 px window gives the canvas, so the Sales Invoice is not cut off', () => {
    const g = layoutFlowGraph({ ...simple(), expanded: new Set(), groupOver: 6 });
    expect(g.ranks.length).toBe(5);
    expect(g.width).toBeLessThanOrEqual(1328);
  });

  it('runs a link that skips columns in a lane above the row, clear of every box and of the links between neighbours', () => {
    const g = layoutFlowGraph({ ...simple(), expanded: new Set(), groupOver: 6 });
    const skip = g.edges.find((x) => x.from === 'so:HC-SO-2612-010' && x.to === 'do:HC-DO-2612-010');
    expect(skip?.laneY).not.toBeNull();
    const lane = skip?.laneY as number;
    expect(lane).toBeGreaterThanOrEqual(0);
    for (const it of g.items) {
      const spans = it.x + GRAPH_BOX.nodeW > (skip?.x1 ?? 0) && it.x < (skip?.x2 ?? 0);
      if (spans) expect(lane < it.y || lane > it.y + GRAPH_BOX.nodeH).toBe(true);
    }
    for (const ed of g.edges.filter((x) => x !== skip)) {
      expect(ed.laneY).toBeNull();
      expect(Math.min(ed.y1, ed.y2)).toBeGreaterThan(lane);
    }
    expect(edgePath(skip as LaidEdge)).toContain(` ${lane} `);
  });

  it('gives two skip links over the same row different lanes', () => {
    const base = simple();
    const g = layoutFlowGraph({
      nodes: [...base.nodes, n('dr', 'HC-DR-2612-010')],
      edges: [...base.edges, e('grn:HC-GRN-2612-010', 'dr:HC-DR-2612-010'), e('so:HC-SO-2612-010', 'dr:HC-DR-2612-010', 'provenance')],
      expanded: new Set(), groupOver: 6,
    });
    const lanes = g.edges.filter((x) => x.laneY != null).map((x) => x.laneY);
    expect(lanes.length).toBeGreaterThanOrEqual(2);
    expect(new Set(lanes).size).toBe(lanes.length);
  });
});
