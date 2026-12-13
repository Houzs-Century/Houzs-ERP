import { describe, expect, it } from 'vitest';
import { render, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { DocumentRelationshipMapModal, type ChainNode } from './DocumentRelationshipMapModal';
import { FlowGraphCanvas } from '../../vendor/scm/components/FlowGraph';
import { layoutFlowGraph } from '../../vendor/scm/lib/flow-graph-layout';
import type { FlowEdge, FlowNode } from '../../vendor/scm/lib/flow-queries';
import { MobileRelationshipMap } from '../../mobile/MobileRelationshipMap';

const nodes: FlowNode[] = [
  { key: 'so:SO-1', type: 'so', id: 'SO-1', label: 'SO-1', status: 'CONFIRMED', isAnchor: true, date: '2026-12-01', qty: 4 },
  { key: 'do:d1', type: 'do', id: 'd1', label: 'DO-1', status: 'DELIVERED', isAnchor: false, date: '2026-12-03', qty: 4 },
  { key: 'po:p1', type: 'po', id: 'p1', label: 'PO-1', status: 'RECEIVED', isAnchor: false, date: '2026-11-20', qty: 1234.5 },
];
const edges: FlowEdge[] = [
  { from: 'so:SO-1', to: 'do:d1', kind: 'full' },
  { from: 'so:SO-1', to: 'po:p1', kind: 'value', linkage: 'provenance' },
];
const chain: ChainNode[] = [
  { type: 'Customer PO', doc: 'Not linked', meta: '-', state: 'pending' },
  { type: 'Sales Order', doc: 'SO-1', meta: 'This document', state: 'current' },
  { type: 'Delivery Order', doc: 'DO-1', meta: 'Tap to open', state: 'done' },
  { type: 'Sales Invoice', doc: 'Not created', meta: 'On completion', state: 'pending' },
  { type: 'Purchase Order', doc: 'PO-1', meta: 'Tap to open', state: 'done' },
  { type: 'GRN', doc: 'Not created', meta: 'On supplier delivery', state: 'pending' },
  { type: 'Purchase Invoice', doc: 'Not created', meta: 'On supplier billing', state: 'pending' },
];

const withFlow = (ui: ReactElement) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(['document-flow', 'so', 'SO-1'], { nodes, edges, rootSos: ['SO-1'] });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

const fullMapCard = (key: string) => {
  const layout = layoutFlowGraph({ nodes, edges, expanded: new Set(), groupOver: 6 });
  const { container, unmount } = render(
    <FlowGraphCanvas layout={layout} floatingKeys={new Set()} hasAnchor canOpen={() => true} onOpen={() => {}} onToggleGroup={() => {}} />,
  );
  const el = container.querySelector<HTMLElement>(`[data-node="${key}"]`)!;
  const [title, , facts] = [...el.children] as HTMLElement[];
  const out = { bg: el.style.background, border: el.style.border, accent: title!.style.color, facts: facts!.textContent };
  unmount();
  return out;
};

const compactCard = (label: string) => {
  const { getAllByTestId, unmount } = withFlow(
    <DocumentRelationshipMapModal open nodes={chain} onClose={() => {}} fullMap={{ type: 'so', id: 'SO-1' }} />,
  );
  const card = getAllByTestId('chain-card').find((c) => c.textContent.includes(label))!;
  const out = {
    bg: card.style.background,
    border: card.style.border,
    accent: within(card).getByTestId('chain-card-title').style.color,
    facts: within(card).getByTestId('chain-card-facts').textContent,
  };
  unmount();
  return out;
};

describe('compact relationship window and full map draw a document type the same way', () => {
  it.each([
    ['po:p1', 'PO-1'],
    ['do:d1', 'DO-1'],
    ['so:SO-1', 'SO-1'],
  ])('%s: same colours and the same status / date / quantity line', (key, label) => {
    const full = fullMapCard(key);
    const compact = compactCard(label);
    expect(compact.accent).toBe(full.accent);
    expect(compact.bg).toBe(full.bg);
    expect(compact.facts).toBe(full.facts);
    expect(compact.facts).not.toBe('');
  });

  it('keeps the anchor border identical and shows a slot with no document as not created', () => {
    expect(compactCard('SO-1').border).toBe(fullMapCard('so:SO-1').border);
    const { getAllByTestId } = withFlow(
      <DocumentRelationshipMapModal open nodes={chain} onClose={() => {}} fullMap={{ type: 'so', id: 'SO-1' }} />,
    );
    const grn = getAllByTestId('chain-card').find((c) => c.dataset.flowType === 'grn')!;
    expect(within(grn).getByTestId('chain-card-facts').textContent).toBe('On supplier delivery');
    expect(grn.style.border).toContain('dashed');
  });

  it.each([
    ['po:p1', 'PO-1'],
    ['do:d1', 'DO-1'],
  ])('%s on the phone chain: same colours and the same status / date / quantity line', (key, label) => {
    const full = fullMapCard(key);
    const { getAllByTestId } = withFlow(<MobileRelationshipMap type="so" id="SO-1" onClose={() => {}} />);
    const card = getAllByTestId('map-card-title').map((t) => t.parentElement!).find((c) => c.textContent.includes(label))!;
    expect(within(card).getByTestId('map-card-title').style.color).toBe(full.accent);
    expect(card.style.background).toBe(full.bg);
    expect(within(card).getByTestId('map-card-facts').textContent).toBe(full.facts);
  });
});
