import { useSyncExternalStore } from 'react';
import { fmtQty } from '@2990s/shared';
import { FLOW_NODE_META } from '../lib/flow-node-meta';
import { flowCardTone } from '../lib/flow-card-tone';
import { GRAPH_BOX, edgePath, type GraphLayout, type LaidEdge, type LaidItem } from '../lib/flow-graph-layout';
import type { FlowEdgeKind, FlowNode, FlowNodeType } from '../lib/flow-queries';
import { statusLabel, humaniseStatusKey, type StatusDocType } from '../../../../../shared/src/vendor/scm/lib/status-pill';

const STATUS_DOC_TYPE: Partial<Record<FlowNodeType, StatusDocType>> = {
  so: 'so', do: 'do', si: 'si', po: 'po', grn: 'grn', pi: 'pi', dr: 'dr', pr: 'pr',
};
/** Plain-language status of a node: the canonical label where the type has one, else the humanised key; never the raw database value. */
export const flowStatusLabel = (n: Pick<FlowNode, 'type' | 'status'>): string => {
  const docType = STATUS_DOC_TYPE[n.type];
  return docType ? statusLabel(docType, n.status) : humaniseStatusKey(n.status);
};

export const EDGE_COLOR: Record<FlowEdgeKind, string> = { full: '#2563eb', partial: '#dc2626', value: '#ea580c', payment: '#16a34a' };
export const PROVENANCE_COLOR = '#94a3b8';
export const FLOATING_COLOR = '#7c3aed';
export const GOODS_COLOR = '#0d9488';
export const LOT_COLOR = '#78716c';

const EDGE_TITLE: Record<string, string> = {
  provenance: 'Bought for - procurement provenance',
  floating: 'Live MRP pairing - recomputed on every view; may change',
  shipped: "Goods shipped on - this Delivery Order took the purchase order's goods",
  reserved: "Stock held for - this Sales Order holds the purchase order's goods on the shelf",
  lot: 'Stock moved - the units travelled this way through stock',
  loaner: 'Loaner out - this consignment lends goods to the customer of this Sales Order',
};

export const FLOW_LEGEND: Array<{ key: string; color: string; label: string; dashed?: boolean }> = [
  { key: 'full', color: EDGE_COLOR.full, label: 'Full Transfer' },
  { key: 'partial', color: EDGE_COLOR.partial, label: 'Partial Transfer' },
  { key: 'payment', color: EDGE_COLOR.payment, label: 'Payment' },
  { key: 'provenance', color: PROVENANCE_COLOR, label: 'Bought for (provenance)' },
  { key: 'goods', color: GOODS_COLOR, label: 'Goods shipped on / stock held for' },
  { key: 'lot', color: LOT_COLOR, label: 'Stock moved (lot trace)', dashed: true },
  { key: 'loaner', color: GOODS_COLOR, label: 'Loaner out (consignment for a Sales Order)', dashed: true },
  { key: 'floating', color: FLOATING_COLOR, label: 'Live MRP pairing (floating)', dashed: true },
];

const edgeStyle = (e: LaidEdge): { color: string; marker: string; dash: string | undefined; title: string | null } => {
  if (e.floating) return { color: FLOATING_COLOR, marker: 'floating', dash: '7 5', title: EDGE_TITLE.floating };
  if (e.linkage === 'shipped' || e.linkage === 'reserved') return { color: GOODS_COLOR, marker: 'goods', dash: e.linkage === 'reserved' ? '3 4' : undefined, title: EDGE_TITLE[e.linkage] };
  if (e.linkage === 'loaner') return { color: GOODS_COLOR, marker: 'goods', dash: '2 3', title: EDGE_TITLE.loaner };
  if (e.linkage === 'lot') return { color: LOT_COLOR, marker: 'lot', dash: '5 4', title: EDGE_TITLE.lot };
  if (e.linkage === 'provenance' || (e.linkage == null && e.kind === 'value')) return { color: PROVENANCE_COLOR, marker: 'provenance', dash: undefined, title: EDGE_TITLE.provenance };
  return { color: EDGE_COLOR[e.kind], marker: e.kind, dash: undefined, title: null };
};

/** One line of facts under a document: status, date and total quantity, whichever are known. */
export const nodeFacts = (n: Pick<FlowNode, 'type' | 'status' | 'date' | 'qty'>): string =>
  [n.status ? flowStatusLabel(n) : null, n.date ?? null, n.qty != null ? `Qty ${fmtQty(n.qty)}` : null].filter(Boolean).join(' . ');

const NARROW_QUERY = '(max-width: 767px)';
const narrowQuery = (): MediaQueryList | null => (typeof window.matchMedia === 'function' ? window.matchMedia(NARROW_QUERY) : null);
const subscribeNarrow = (cb: () => void) => {
  const mq = narrowQuery();
  mq?.addEventListener('change', cb);
  return () => mq?.removeEventListener('change', cb);
};
/** True on a phone-width screen, where the map is read as a list rather than a canvas. */
export const useNarrowScreen = (): boolean =>
  useSyncExternalStore(subscribeNarrow, () => narrowQuery()?.matches ?? false, () => false);

type Actions = {
  canOpen: (n: FlowNode) => boolean;
  onOpen: (n: FlowNode) => void;
  onToggleGroup: (groupKey: string) => void;
};

function ItemBody({ it }: { it: LaidItem }) {
  const meta = FLOW_NODE_META[it.type];
  if (it.kind === 'group') {
    return (
      <>
        <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: meta.accent }}>{meta.title}</div>
        <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--c-ink)' }}>{it.label}</div>
        <div title={it.members.map((m) => m.label).join(', ')} style={{ fontSize: 11, color: 'var(--fg-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {it.members.slice(0, 2).map((m) => m.label).join(', ')}{it.members.length > 2 ? ` +${it.members.length - 2} more` : ''}
        </div>
        <div style={{ fontSize: 11, fontWeight: 600, color: meta.accent }}>Show all</div>
      </>
    );
  }
  const n = it.node;
  const facts = nodeFacts(n);
  return (
    <>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: meta.accent }}>
        {meta.title}{n.isAnchor ? ' - this document' : ''}
      </div>
      <div style={{ fontSize: 14, fontWeight: 600, lineHeight: '18px', color: 'var(--c-ink)', overflowWrap: 'anywhere', textDecoration: it.cancelled ? 'line-through' : 'none' }}>{n.label}</div>
      {facts && <div style={{ fontSize: 11, lineHeight: '14px', color: 'var(--fg-muted)', overflowWrap: 'anywhere' }}>{facts}</div>}
    </>
  );
}

const itemTone = (it: LaidItem) => flowCardTone(it.type, it.kind === 'doc' && it.node.isAnchor ? 'anchor' : 'linked');
const itemBg = (it: LaidItem) => itemTone(it).background;
const itemBorder = (it: LaidItem, floatingKeys: ReadonlySet<string>) => {
  if (it.kind === 'doc' && it.node.isAnchor) return itemTone(it).border;
  if (it.kind === 'group') return `1.5px dashed ${FLOW_NODE_META[it.type].accent}`;
  if (floatingKeys.has(it.key)) return `1.5px dashed ${FLOATING_COLOR}`;
  if (it.onPath) return '1.5px solid #d4a017';
  return itemTone(it).border;
};
const clickOf = (it: LaidItem, a: Actions) => {
  if (it.kind === 'group') return () => a.onToggleGroup(it.key);
  return a.canOpen(it.node) ? () => a.onOpen(it.node) : null;
};

/** The desktop canvas: one box per document or folded group, curved links between them, the current document's own path outlined. */
export function FlowGraphCanvas({ layout, floatingKeys, hasAnchor, ...a }: Actions & { layout: GraphLayout; floatingKeys: ReadonlySet<string>; hasAnchor: boolean }) {
  const { nodeW, nodeH } = GRAPH_BOX;
  const markers: Record<string, string> = { ...EDGE_COLOR, provenance: PROVENANCE_COLOR, floating: FLOATING_COLOR, goods: GOODS_COLOR, lot: LOT_COLOR };
  return (
    <div data-testid="flow-graph-canvas" style={{ position: 'relative', width: layout.width, height: layout.height, margin: 'auto', flex: 'none' }}>
      <svg width={layout.width} height={layout.height} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        <defs>
          {Object.entries(markers).map(([k, color]) => (
            <marker key={k} id={`flow-arrow-${k}`} markerWidth="9" markerHeight="9" refX="7" refY="3" orient="auto" markerUnits="strokeWidth">
              <path d="M0,0 L7,3 L0,6 Z" fill={color} />
            </marker>
          ))}
        </defs>
        {layout.edges.map((e) => {
          const st = edgeStyle(e);
          const faded = hasAnchor && !e.onPath;
          return (
            <path
              key={e.key}
              data-edge={`${e.from}>${e.to}`}
              d={edgePath(e)}
              fill="none" stroke={st.color} strokeWidth={e.onPath ? 2.5 : 1.5} strokeOpacity={faded ? 0.45 : 1}
              strokeDasharray={st.dash}
              markerEnd={`url(#flow-arrow-${st.marker})`}
              style={st.title ? { pointerEvents: 'stroke' } : undefined}
            >
              {st.title && <title>{st.title}</title>}
            </path>
          );
        })}
      </svg>
      {layout.items.map((it) => {
        const click = clickOf(it, a);
        return (
          <div
            key={it.key}
            data-node={it.key}
            role={click ? 'button' : undefined}
            tabIndex={click ? 0 : undefined}
            onClick={click ?? undefined}
            onKeyDown={click ? (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); click(); } } : undefined}
            title={it.kind === 'group' ? 'Show every document in this group' : click ? 'Open document' : undefined}
            style={{
              position: 'absolute', left: it.x, top: it.y, width: nodeW, height: nodeH,
              boxSizing: 'border-box', borderRadius: 8, padding: '8px 10px', overflow: 'hidden',
              background: itemBg(it), border: itemBorder(it, floatingKeys),
              cursor: click ? 'pointer' : 'default',
              display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 2,
              opacity: it.cancelled ? 0.55 : hasAnchor && !it.onPath ? 0.8 : 1,
              boxShadow: '0 1px 2px rgba(0,0,0,0.06)',
            }}
          >
            <ItemBody it={it} />
          </div>
        );
      })}
    </div>
  );
}

/** The phone list: the same layout read column by column, each card saying what it came from. */
export function FlowGraphList({ layout, floatingKeys, ...a }: Actions & { layout: GraphLayout; floatingKeys: ReadonlySet<string> }) {
  return (
    <div data-testid="flow-graph-list" style={{ display: 'flex', flexDirection: 'column', gap: 14, width: '100%' }}>
      {layout.ranks.map((col, ci) => (
        <div key={ci}>
          <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.12em', textTransform: 'uppercase', color: 'var(--fg-muted)', margin: '0 2px 6px' }}>Step {ci + 1}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {col.map((it) => {
              const click = clickOf(it, a);
              return (
                <div
                  key={it.key}
                  data-node={it.key}
                  role={click ? 'button' : undefined}
                  tabIndex={click ? 0 : undefined}
                  onClick={click ?? undefined}
                  style={{
                    boxSizing: 'border-box', width: '100%', borderRadius: 8, padding: '8px 10px',
                    background: itemBg(it), border: itemBorder(it, floatingKeys), cursor: click ? 'pointer' : 'default',
                    display: 'flex', flexDirection: 'column', gap: 2, opacity: it.cancelled ? 0.55 : 1,
                  }}
                >
                  <ItemBody it={it} />
                  {it.from.length > 0 && (
                    <div style={{ fontSize: 11, color: 'var(--fg-muted)', overflowWrap: 'anywhere' }}>From {it.from.join(', ')}</div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
