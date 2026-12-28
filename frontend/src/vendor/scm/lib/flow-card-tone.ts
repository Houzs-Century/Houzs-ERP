import { FLOW_NODE_META } from './flow-node-meta';
import type { FlowNodeType } from './flow-queries';

export type FlowCardState = 'anchor' | 'linked' | 'pending';
export type FlowCardTone = { background: string; border: string; accent: string };

export const FLOW_ANCHOR_BG = 'var(--hz-dk-warning-bg, #fff7d6)';
export const FLOW_ANCHOR_BORDER = '2px solid #d4a017';
export const FLOW_PENDING_BG = 'var(--hz-dk-surface-2, #f8fafc)';
export const FLOW_PENDING_BORDER = '1px dashed var(--hz-dk-border-strong, #cbd5e1)';
export const FLOW_NEUTRAL_ACCENT = 'var(--hz-dk-ink-muted, #64748b)';
export const FLOW_LINKED_BORDER = '1px solid var(--c-line)';

/** The colours of one document card, shared by the compact relationship window, the full map and the phone map so a document type looks the same everywhere. */
export function flowCardTone(type: FlowNodeType | null, state: FlowCardState): FlowCardTone {
  const accent = type ? FLOW_NODE_META[type].accent : FLOW_NEUTRAL_ACCENT;
  if (state === 'anchor') return { background: FLOW_ANCHOR_BG, border: FLOW_ANCHOR_BORDER, accent };
  if (state === 'pending') return { background: FLOW_PENDING_BG, border: FLOW_PENDING_BORDER, accent: FLOW_NEUTRAL_ACCENT };
  return { background: type ? FLOW_NODE_META[type].bg : FLOW_PENDING_BG, border: FLOW_LINKED_BORDER, accent };
}

const CHAIN_TITLE_ALIAS: Readonly<Partial<Record<string, FlowNodeType>>> = {
  GRN: 'grn',
  Payments: 'payment',
  'Loaner out': 'cdo',
  'Loaner for Sales Order': 'so',
};
const TYPE_BY_TITLE: ReadonlyMap<string, FlowNodeType> = new Map(
  (Object.keys(FLOW_NODE_META) as FlowNodeType[]).map((t) => [FLOW_NODE_META[t].title, t]),
);

/** The document type a compact-window slot stands for, read from its title ("GRN", "Sales Order"); null for a slot that is not one of our documents (Customer PO). */
export const chainFlowType = (title: string): FlowNodeType | null =>
  CHAIN_TITLE_ALIAS[title] ?? TYPE_BY_TITLE.get(title) ?? null;
