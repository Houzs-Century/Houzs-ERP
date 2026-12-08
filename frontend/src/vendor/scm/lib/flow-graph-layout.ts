import type { FlowEdge, FlowNode, FlowNodeType } from './flow-queries';
import { FLOW_NODE_META } from './flow-node-meta';

export type GraphBox = { nodeW: number; nodeH: number; colGap: number; rowGap: number; pad: number };
/** More documents of one type in one column than this fold into one group node. */
export const FLOW_GROUP_OVER = 6;
/** Up to this many documents of one type in one column that lie on the current document's own path stay open when the rest of the column folds. */
export const FLOW_PATH_KEEP = 12;
export const GRAPH_BOX: GraphBox = { nodeW: 200, nodeH: 104, colGap: 56, rowGap: 22, pad: 28 };

export type LaidDoc = { kind: 'doc'; key: string; type: FlowNodeType; node: FlowNode };
export type LaidGroup = { kind: 'group'; key: string; type: FlowNodeType; members: FlowNode[]; label: string };
export type LaidItem = (LaidDoc | LaidGroup) & {
  rank: number;
  x: number;
  y: number;
  onPath: boolean;
  cancelled: boolean;
  from: string[];
};
/** `laneY` is set on a link that skips a column: it runs along that height in the gap above its row instead of under the boxes it passes. */
export type LaidEdge = FlowEdge & { key: string; onPath: boolean; floating: boolean; x1: number; y1: number; x2: number; y2: number; laneY: number | null };
export type GraphLayout = {
  items: LaidItem[];
  edges: LaidEdge[];
  ranks: LaidItem[][];
  width: number;
  height: number;
};

export type LayoutInput = {
  nodes: readonly FlowNode[];
  edges: readonly FlowEdge[];
  floatingEdges?: ReadonlyArray<{ from: string; to: string }>;
  expanded: ReadonlySet<string>;
  groupOver: number;
  box?: GraphBox;
};

const isCancelled = (n: FlowNode) => ['CANCELLED', 'VOID', 'VOIDED', 'REVERSED'].includes((n.status ?? '').toUpperCase());

/** PURE. Column of every node: the longest chain of links leading into it, so every link points right. A link that closes a loop is ignored for ranking only. */
export function rankNodes(keys: readonly string[], edges: ReadonlyArray<{ from: string; to: string }>): Map<string, number> {
  const known = new Set(keys);
  const out = new Map<string, string[]>();
  for (const e of edges) {
    if (!known.has(e.from) || !known.has(e.to) || e.from === e.to) continue;
    const list = out.get(e.from) ?? [];
    list.push(e.to);
    out.set(e.from, list);
  }
  const state = new Map<string, 1 | 2>();
  const order: string[] = [];
  const back = new Set<string>();
  const visit = (k: string) => {
    const stack: Array<[string, number]> = [[k, 0]];
    state.set(k, 1);
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const children = out.get(top[0]) ?? [];
      if (top[1] >= children.length) {
        state.set(top[0], 2);
        order.push(top[0]);
        stack.pop();
        continue;
      }
      const next = children[top[1]];
      top[1] += 1;
      const s = state.get(next);
      if (s === 1) back.add(`${top[0]}>${next}`);
      else if (s === undefined) {
        state.set(next, 1);
        stack.push([next, 0]);
      }
    }
  };
  for (const k of keys) if (!state.has(k)) visit(k);
  const rank = new Map<string, number>(keys.map((k) => [k, 0]));
  for (const k of order.reverse()) {
    for (const to of out.get(k) ?? []) {
      if (back.has(`${k}>${to}`)) continue;
      rank.set(to, Math.max(rank.get(to) ?? 0, (rank.get(k) ?? 0) + 1));
    }
  }
  return rank;
}

/** PURE. The anchor and every node reachable from it forwards or backwards: the current document's own path. */
export function anchorPath(anchor: string | null, edges: ReadonlyArray<{ from: string; to: string }>): Set<string> {
  const path = new Set<string>();
  if (!anchor) return path;
  path.add(anchor);
  const walk = (dir: 'down' | 'up') => {
    const seen = new Set([anchor]);
    const queue = [anchor];
    while (queue.length > 0) {
      const k = queue.shift() as string;
      for (const e of edges) {
        const [a, b] = dir === 'down' ? [e.from, e.to] : [e.to, e.from];
        if (a !== k || seen.has(b)) continue;
        seen.add(b);
        path.add(b);
        queue.push(b);
      }
    }
    return seen;
  };
  walk('down');
  walk('up');
  return path;
}

/**
 * PURE. Lays out any Relationship Map graph left to right. More than `groupOver`
 * documents of one type in one column fold into one group node ("12 Delivery
 * Orders") unless the group key is in `expanded`; the anchor, and the documents on
 * its own path (up to FLOW_PATH_KEEP), stay open. Rows in
 * a column follow the average row of the documents that link into them, so
 * many-to-many links cross as little as they can.
 */
export function layoutFlowGraph(input: LayoutInput): GraphLayout {
  const box = input.box ?? GRAPH_BOX;
  const byKey = new Map(input.nodes.map((n) => [n.key, n]));
  const allEdges = [
    ...input.edges.map((e) => ({ ...e, floating: false })),
    ...(input.floatingEdges ?? []).map((e) => ({ from: e.from, to: e.to, kind: 'value' as const, linkage: 'provenance' as const, floating: true })),
  ].filter((e) => byKey.has(e.from) && byKey.has(e.to));
  const rank = rankNodes([...byKey.keys()], allEdges);
  const anchor = input.nodes.find((n) => n.isAnchor)?.key ?? null;
  const onPath = anchorPath(anchor, allEdges);

  const itemOf = new Map<string, string>();
  const items = new Map<string, LaidDoc | LaidGroup>();
  const buckets = new Map<string, FlowNode[]>();
  for (const n of input.nodes) {
    const b = `${rank.get(n.key) ?? 0}:${n.type}`;
    const list = buckets.get(b) ?? [];
    list.push(n);
    buckets.set(b, list);
  }
  for (const [b, list] of buckets) {
    const gKey = `group:${b}`;
    const foldable = list.filter((n) => !n.isAnchor);
    const onPathHere = foldable.filter((n) => onPath.has(n.key));
    const keepOpen = new Set(onPathHere.length <= FLOW_PATH_KEEP ? onPathHere.map((n) => n.key) : []);
    const rest = foldable.filter((n) => !keepOpen.has(n.key));
    if (foldable.length > input.groupOver && rest.length >= 2 && !input.expanded.has(gKey)) {
      const members = [...rest].sort((a, z) => a.label.localeCompare(z.label));
      const meta = FLOW_NODE_META[members[0].type];
      items.set(gKey, { kind: 'group', key: gKey, type: members[0].type, members, label: `${members.length} ${meta.plural}` });
      for (const m of members) itemOf.set(m.key, gKey);
      for (const n of list) if (n.isAnchor || keepOpen.has(n.key)) { items.set(n.key, { kind: 'doc', key: n.key, type: n.type, node: n }); itemOf.set(n.key, n.key); }
    } else {
      for (const n of list) { items.set(n.key, { kind: 'doc', key: n.key, type: n.type, node: n }); itemOf.set(n.key, n.key); }
    }
  }

  const rankOfItem = (k: string): number => {
    const it = items.get(k);
    if (!it) return 0;
    return it.kind === 'doc' ? rank.get(it.key) ?? 0 : rank.get(it.members[0].key) ?? 0;
  };
  const edgeMap = new Map<string, LaidEdge>();
  const fromLabels = new Map<string, Set<string>>();
  const labelOfItem = (k: string): string => {
    const it = items.get(k);
    if (!it) return k;
    return it.kind === 'doc' ? it.node.label : it.label;
  };
  for (const e of allEdges) {
    const a = itemOf.get(e.from);
    const b = itemOf.get(e.to);
    if (!a || !b || a === b) continue;
    const k = `${a}>${b}>${e.floating ? 'floating' : e.linkage ?? e.kind}`;
    const path = onPath.has(e.from) && onPath.has(e.to);
    const prev = edgeMap.get(k);
    if (prev) { prev.onPath = prev.onPath || path; continue; }
    edgeMap.set(k, { from: a, to: b, kind: e.kind, linkage: e.linkage, key: k, onPath: path, floating: e.floating, x1: 0, y1: 0, x2: 0, y2: 0, laneY: null });
    const set = fromLabels.get(b) ?? new Set<string>();
    set.add(labelOfItem(a));
    fromLabels.set(b, set);
  }

  const maxRank = Math.max(0, ...[...items.keys()].map(rankOfItem));
  const columns: string[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const k of items.keys()) columns[rankOfItem(k)].push(k);
  const rowOf = new Map<string, number>();
  const ins = new Map<string, string[]>();
  for (const e of edgeMap.values()) {
    const list = ins.get(e.to) ?? [];
    list.push(e.from);
    ins.set(e.to, list);
  }
  const labelSort = (a: string, z: string) => labelOfItem(a).localeCompare(labelOfItem(z));
  columns.forEach((col, ci) => {
    const score = (k: string) => {
      const rows = (ins.get(k) ?? []).map((p) => rowOf.get(p)).filter((r): r is number => r !== undefined);
      return rows.length > 0 ? rows.reduce((s, r) => s + r, 0) / rows.length : Number.POSITIVE_INFINITY;
    };
    col.sort((a, z) => (ci === 0 ? 0 : score(a) - score(z)) || labelSort(a, z));
    col.forEach((k, i) => rowOf.set(k, i));
  });

  const tallest = Math.max(1, ...columns.map((c) => c.length));
  const colH = (n: number) => n * box.nodeH + Math.max(0, n - 1) * box.rowGap;
  const fullH = colH(tallest);
  const laid = new Map<string, LaidItem>();
  columns.forEach((col, ci) => {
    const top = box.pad;
    col.forEach((k, i) => {
      const it = items.get(k) as LaidDoc | LaidGroup;
      const members = it.kind === 'doc' ? [it.node] : it.members;
      laid.set(k, {
        ...it,
        rank: ci,
        x: box.pad + ci * (box.nodeW + box.colGap),
        y: top + i * (box.nodeH + box.rowGap),
        onPath: members.some((m) => onPath.has(m.key)),
        cancelled: members.every(isCancelled),
        from: [...(fromLabels.get(k) ?? [])].sort(),
      });
    });
  });

  const lanesAbove = new Map<number, number>();
  const edges = [...edgeMap.values()].map((e) => {
    const a = laid.get(e.from) as LaidItem;
    const b = laid.get(e.to) as LaidItem;
    const base = { ...e, x1: a.x + box.nodeW, y1: a.y + box.nodeH / 2, x2: b.x, y2: b.y + box.nodeH / 2 };
    if (b.rank - a.rank < 2) return base;
    const top = Math.min(a.y, b.y);
    const used = lanesAbove.get(top) ?? 0;
    lanesAbove.set(top, used + 1);
    const room = top === box.pad ? box.pad : box.rowGap;
    const step = Math.max(2, Math.floor((room - 4) / 4));
    return { ...base, laneY: top - 4 - (used % 4) * step };
  });
  const ranks = columns.map((col) => col.map((k) => laid.get(k) as LaidItem));
  return {
    items: ranks.flat(),
    edges,
    ranks,
    width: box.pad * 2 + (maxRank + 1) * box.nodeW + maxRank * box.colGap,
    height: box.pad * 2 + fullH,
  };
}

/** PURE. The SVG path of one laid link: a curve to the next column, or for a link that skips columns, out to its lane above the row, along it, and back down. */
export function edgePath(e: Pick<LaidEdge, 'x1' | 'y1' | 'x2' | 'y2' | 'laneY'>): string {
  if (e.laneY == null) {
    const mx = (e.x1 + e.x2) / 2;
    return `M ${e.x1} ${e.y1} C ${mx} ${e.y1}, ${mx} ${e.y2}, ${e.x2 - 2} ${e.y2}`;
  }
  const r = 16;
  return `M ${e.x1} ${e.y1} C ${e.x1 + r} ${e.y1}, ${e.x1 + r} ${e.laneY}, ${e.x1 + 2 * r} ${e.laneY} L ${e.x2 - 2 * r} ${e.laneY} C ${e.x2 - r} ${e.laneY}, ${e.x2 - r} ${e.y2}, ${e.x2 - 2} ${e.y2}`;
}

/** PURE. True when two laid boxes overlap: the layout test's no-overlap check. */
export const boxesOverlap = (a: { x: number; y: number }, b: { x: number; y: number }, box: GraphBox = GRAPH_BOX): boolean =>
  a.x < b.x + box.nodeW && b.x < a.x + box.nodeW && a.y < b.y + box.nodeH && b.y < a.y + box.nodeH;
