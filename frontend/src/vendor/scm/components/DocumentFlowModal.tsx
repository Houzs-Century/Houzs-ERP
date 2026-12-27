import { useMemo, useState } from 'react';
import { useOpenDocInTab } from '../../../lib/openDocInTab';
import { useAuth } from '../../../auth/AuthContext';
import {
  useDocumentFlow,
  usePoSoCoverage,
  buildFloatingOverlay,
  type FlowNode,
  type FlowNodeType,
} from '../lib/flow-queries';
import { FLOW_NODE_META } from '../lib/flow-node-meta';
import { FLOW_GROUP_OVER, layoutFlowGraph } from '../lib/flow-graph-layout';
import { FlowGraphCanvas, FlowGraphList, FLOW_LEGEND, useNarrowScreen } from './FlowGraph';
import { simplifiedAmendmentPill, STATUS_TONES } from '../../../../../shared/src/vendor/scm/lib/status-pill';

type Props = { type: FlowNodeType; id: string; open: boolean; onClose: () => void };

export function DocumentFlowModal({ type, id, open, onClose }: Props) {
  const openDoc = useOpenDocInTab();
  const { can, pageAccess } = useAuth();
  const { data, isLoading, isError } = useDocumentFlow(open ? type : null, open ? id : null);
  const covType = type === 'po' || type === 'grn' || type === 'pi' ? type : null;
  const cov = usePoSoCoverage(open ? covType : null, open && covType ? id : null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const narrow = useNarrowScreen();

  const overlay = useMemo(() => buildFloatingOverlay(data, cov.data), [data, cov.data]);
  const nodes = useMemo(() => [...(data?.nodes ?? []), ...overlay.nodes], [data, overlay]);
  const layout = useMemo(
    () => layoutFlowGraph({ nodes, edges: data?.edges ?? [], floatingEdges: overlay.edges, expanded, groupOver: FLOW_GROUP_OVER }),
    [nodes, data, overlay, expanded],
  );
  if (!open) return null;

  const anchorLabel = data?.nodes.find((n) => n.isAnchor)?.label ?? (type === 'so' ? id : '');
  const floatingKeys = new Set(overlay.nodes.map((n) => n.key));
  const poAmendments = data?.poAmendments ?? [];
  const groups = layout.items.filter((i) => i.kind === 'group').map((i) => i.key);
  const hasAnchor = nodes.some((n) => n.isAnchor);
  const degraded = (data as { degraded?: string[] } | undefined)?.degraded ?? [];

  const goPoAmendment = (amendmentId: string) => {
    onClose();
    openDoc(`/scm/po-amendments/${amendmentId}`);
  };
  const canOpen = (n: FlowNode) => {
    const m = FLOW_NODE_META[n.type];
    return !!m.route && (can('scm.access') || (m.page != null && pageAccess(m.page) !== 'none'));
  };
  const onOpen = (n: FlowNode) => {
    const route = FLOW_NODE_META[n.type].route;
    if (!route) return;
    onClose();
    openDoc(route(n.id));
  };
  const onToggleGroup = (k: string) => setExpanded((prev) => new Set([...prev, k]));
  const actions = { canOpen, onOpen, onToggleGroup };
  const empty = !isLoading && !isError && layout.items.length <= 1;

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000,
        display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: 'min(48px, 4vh) min(20px, 3vw)',
      }}
    >
      <div
        role="dialog"
        aria-label="Relationship Map"
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--hz-dk-surface, #fff)', borderRadius: 10, boxShadow: '0 24px 64px rgba(0,0,0,0.3)',
          width: '100%', maxWidth: 1360, maxHeight: 'calc(100vh - 8vh)', display: 'flex', flexDirection: 'column', minWidth: 0,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '14px 18px', borderBottom: '1px solid var(--c-line)' }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--c-burnt)' }}>
              Relationship Map
            </div>
            <div style={{ fontSize: 18, fontWeight: 600, color: 'var(--c-ink)', overflowWrap: 'anywhere' }}>
              {FLOW_NODE_META[type].title} {anchorLabel}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
            {(groups.length > 0 || expanded.size > 0) && (
              <button
                type="button"
                onClick={() => setExpanded(groups.length > 0 ? new Set([...expanded, ...groups]) : new Set())}
                style={{ font: 'inherit', fontSize: 12, border: '1px solid var(--c-line)', background: 'var(--hz-dk-surface, #fff)', borderRadius: 999, padding: '4px 12px', cursor: 'pointer' }}
              >
                {groups.length > 0 ? 'Show all' : 'Group again'}
              </button>
            )}
            <button onClick={onClose} style={{ background: 'transparent', border: 0, cursor: 'pointer', fontSize: 22, color: 'var(--fg-muted)', lineHeight: 1 }} aria-label="Close">×</button>
          </div>
        </div>

        <div style={{ flex: 1, overflow: 'auto', padding: 16, background: 'var(--c-cream)', display: 'flex', minHeight: 'min(460px, 60vh)' }}>
          {isLoading && <div style={{ color: 'var(--fg-muted)', padding: 40, textAlign: 'center', margin: 'auto' }}>Loading map...</div>}
          {isError && <div style={{ color: 'var(--hz-dk-err, #9f1239)', padding: 40, textAlign: 'center', margin: 'auto' }}>Could not load the relationship map.</div>}
          {empty && (
            <div data-testid="flow-graph-empty" style={{ color: 'var(--fg-muted)', padding: 40, textAlign: 'center', margin: 'auto', maxWidth: 420 }}>
              No other document is linked to this one yet.
            </div>
          )}
          {!isLoading && !isError && !empty && (
            narrow
              ? <FlowGraphList layout={layout} floatingKeys={floatingKeys} {...actions} />
              : <FlowGraphCanvas layout={layout} floatingKeys={floatingKeys} hasAnchor={hasAnchor} {...actions} />
          )}
        </div>
        {degraded.length > 0 && (
          <div style={{ padding: '8px 18px', borderTop: '1px solid var(--c-line)', fontSize: 12, color: 'var(--hz-dk-err, #9f1239)' }}>
            Part of the map could not be read ({degraded.join(', ')}); links from that part may be missing.
          </div>
        )}

        {!isLoading && !isError && poAmendments.length > 0 && (
          <div style={{ padding: '12px 18px', borderTop: '1px solid var(--c-line)' }}>
            <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--c-burnt)', marginBottom: 8 }}>
              Amendments off the Purchase Order
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {poAmendments.map((a) => {
                const { label, tone } = simplifiedAmendmentPill(a.status);
                const { bg, fg } = STATUS_TONES[tone];
                return (
                  <button
                    key={a.id}
                    onClick={() => goPoAmendment(a.id)}
                    title="Open PO amendment"
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer',
                      border: '1px solid var(--c-line)', borderRadius: 8, padding: '6px 10px',
                      background: 'var(--hz-dk-surface, #fff)', fontFamily: 'inherit',
                    }}
                  >
                    <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--c-ink)' }}>
                      {a.amendmentNo != null && String(a.amendmentNo).trim() !== '' ? String(a.amendmentNo) : `Amendment ${a.poNumber}`}
                    </span>
                    <span style={{ fontSize: 10.5, fontWeight: 600, borderRadius: 999, padding: '2px 8px', background: bg, color: fg }}>
                      {label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {narrow ? (
          <details style={{ padding: '8px 18px', borderTop: '1px solid var(--c-line)', fontSize: 12 }}>
            <summary style={{ cursor: 'pointer', color: 'var(--fg-muted)' }}>What the lines mean</summary>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
          {FLOW_LEGEND.map((l) => (
            <span key={l.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--c-ink)' }}>
              <span style={{ width: 22, height: 0, borderTop: `3px ${l.dashed ? 'dashed' : 'solid'} ${l.color}` }} />
              {l.label}
            </span>
          ))}
            </div>
          </details>
        ) : (
          <div style={{ display: 'flex', gap: 14, alignItems: 'center', padding: '10px 18px', borderTop: '1px solid var(--c-line)', flexWrap: 'wrap' }}>
          {FLOW_LEGEND.map((l) => (
            <span key={l.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--c-ink)' }}>
              <span style={{ width: 22, height: 0, borderTop: `3px ${l.dashed ? 'dashed' : 'solid'} ${l.color}` }} />
              {l.label}
            </span>
          ))}
          </div>
        )}
      </div>
    </div>
  );
}
