import { useCallback, useMemo } from 'react';
import { useOpenDocInTab } from '../../lib/openDocInTab';
import { useAuth } from '../../auth/AuthContext';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { useDocumentFlow, type FlowNode, type FlowEdge, type FlowNodeType } from '../../vendor/scm/lib/flow-queries';
import type { ChainNode } from '../../components/scm-v2/DocumentRelationshipMapModal';
import { useDocChoice, type DocChoiceApi } from './doc-choice';

type Slot = { type: FlowNodeType; title: string; plural: string; empty: string; route: (id: string) => string; page: string };

const SALES: Slot[] = [
  { type: 'so', title: 'Loaner for Sales Order', plural: 'sales orders', empty: 'Not linked', route: (id) => `/scm/sales-orders/${encodeURIComponent(id)}`, page: 'scm.sales.orders' },
  { type: 'cso', title: 'Consignment Order', plural: 'consignment orders', empty: 'Not linked', route: (id) => `/scm/consignment-orders/${encodeURIComponent(id)}`, page: 'scm.consignment.orders' },
  { type: 'cdo', title: 'Consignment Note', plural: 'consignment notes', empty: 'Not created', route: (id) => `/scm/consignment-notes/${id}`, page: 'scm.consignment.notes' },
  { type: 'cdr', title: 'Consignment Return', plural: 'consignment returns', empty: 'None', route: (id) => `/scm/consignment-returns/${id}`, page: 'scm.consignment.returns' },
];
const PURCHASE: Slot[] = [
  { type: 'pco', title: 'PC Order', plural: 'PC orders', empty: 'Not linked', route: (id) => `/scm/purchase-consignment-orders/${id}`, page: 'scm.consignment.po_orders' },
  { type: 'pcr', title: 'PC Receive', plural: 'PC receives', empty: 'Not received', route: (id) => `/scm/purchase-consignment-receives/${id}`, page: 'scm.consignment.po_receives' },
  { type: 'pcrn', title: 'PC Return', plural: 'PC returns', empty: 'None', route: (id) => `/scm/purchase-consignment-returns/${id}`, page: 'scm.consignment.po_returns' },
];

export type ConsignmentMapType = 'cso' | 'cdo' | 'cdr' | 'pco' | 'pcr' | 'pcrn';

export const slotsFor = (type: ConsignmentMapType): Slot[] => (SALES.some((s) => s.type === type) ? SALES : PURCHASE);

/** The anchor's own ancestors and descendants along the flow edges — siblings
 *  (another PC Order on the same receive) are not part of THIS document's chain. */
export function chainOf(anchorKey: string, nodes: FlowNode[], edges: FlowEdge[]): FlowNode[] {
  const walk = (dir: 'up' | 'down') => {
    const seen = new Set<string>();
    const queue = [anchorKey];
    while (queue.length) {
      const k = queue.shift()!;
      for (const e of edges) {
        const next = dir === 'down' ? (e.from === k ? e.to : null) : (e.to === k ? e.from : null);
        if (next && !seen.has(next)) { seen.add(next); queue.push(next); }
      }
    }
    return seen;
  };
  const keep = new Set([anchorKey, ...walk('up'), ...walk('down')]);
  return nodes.filter((n) => keep.has(n.key));
}

/** Pure node builder (exported for tests): one card per slot, the anchor's slot current. */
export function buildConsignmentChainNodes(
  type: ConsignmentMapType,
  docLabel: string,
  linked: FlowNode[],
  canOpen: (s: Slot) => boolean,
): ChainNode[] {
  return slotsFor(type).map((s) => {
    if (s.type === type) return { type: s.title, doc: docLabel, meta: 'This document', state: 'current' };
    const of = linked.filter((n) => n.type === s.type);
    const doc = of.length === 0 ? s.empty : of.length === 1 ? of[0]!.label : `${of.length} ${s.plural}`;
    const meta = of.length === 0 ? '—' : !canOpen(s) ? 'Consignment document' : of.length === 1 ? 'Tap to open' : 'Tap to list';
    return { type: s.title, doc, meta, state: of.length > 0 ? 'done' : 'pending' };
  });
}

export function useConsignmentRelationshipMap(
  type: ConsignmentMapType,
  id: string | null,
  docLabel: string,
): { nodes: ChainNode[]; onNodeClick: (n: ChainNode) => boolean; isError: boolean } & DocChoiceApi {
  const notify = useNotify();
  const openDoc = useOpenDocInTab();
  const { choice, openChoice, closeChoice, pickChoice } = useDocChoice();
  const { can, pageAccess } = useAuth();
  const flow = useDocumentFlow(type, id);

  const linked = useMemo(
    () => (id ? chainOf(`${type}:${id}`, flow.data?.nodes ?? [], flow.data?.edges ?? []) : []),
    [flow.data, type, id],
  );
  const canOpen = useCallback((s: Slot) => can('scm.access') || pageAccess(s.page) !== 'none', [can, pageAccess]);
  const nodes = useMemo(() => {
    const built = buildConsignmentChainNodes(type, docLabel, linked, canOpen);
    if (!flow.isError) return built;
    return built.map((n): ChainNode => (n.state === 'current' ? n : { ...n, doc: 'Could not load', meta: 'Close and open the map again' }));
  }, [type, docLabel, linked, canOpen, flow.isError]);

  const onNodeClick = useCallback((n: ChainNode): boolean => {
    const slot = slotsFor(type).find((s) => s.title === n.type);
    if (!slot || slot.type === type) return false;
    const of = linked.filter((x) => x.type === slot.type);
    if (of.length === 0) return false;
    if (!canOpen(slot)) {
      void notify({
        title: `${slot.title}s are not open to you`,
        body: `This document links to ${of.map((x) => x.label).join(', ')}. Ask an admin for access to open it.`,
      });
      return false;
    }
    if (of.length === 1) { openDoc(slot.route(of[0]!.id)); return true; }
    openChoice({
      title: `More than one ${slot.title.toLowerCase()}`,
      intro: `This document links to several ${slot.plural}. Pick one to open it.`,
      docs: of.map((x) => ({ id: x.id, label: x.label, sub: x.status, to: slot.route(x.id) })),
    });
    return false;
  }, [type, linked, canOpen, notify, openDoc, openChoice]);

  return { nodes, onNodeClick, isError: flow.isError, choice, openChoice, closeChoice, pickChoice };
}
