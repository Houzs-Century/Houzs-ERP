import type { FlowNodeType } from './flow-queries';

export type FlowNodeMeta = {
  title: string;
  plural: string;
  route: ((id: string) => string) | null;
  page: string | null;
  mobileModule: string | null;
  bg: string;
  accent: string;
};

/** One table for every Relationship Map surface (desktop graph, mobile list): what a node type is called, where it opens, and which page gate decides whether the viewer may open it. */
export const FLOW_NODE_META: Record<FlowNodeType, FlowNodeMeta> = {
  so: { title: 'Sales Order', plural: 'Sales Orders', route: (id) => `/scm/sales-orders/${encodeURIComponent(id)}`, page: 'scm.sales.orders', mobileModule: null, bg: 'var(--hz-dk-learning-soft, #eef2ff)', accent: 'var(--hz-dk-learning, #4f46e5)' },
  do: { title: 'Delivery Order', plural: 'Delivery Orders', route: (id) => `/scm/delivery-orders/${id}`, page: 'scm.sales.delivery', mobileModule: 'delivery-orders-mfg', bg: 'var(--hz-dk-primary-soft, #ecfeff)', accent: 'var(--hz-dk-primary-ink, #0891b2)' },
  si: { title: 'Sales Invoice', plural: 'Sales Invoices', route: (id) => `/scm/sales-invoices/${id}`, page: 'scm.sales.invoices', mobileModule: 'sales-invoices', bg: 'var(--hz-dk-accent-soft, #fff7ed)', accent: 'var(--hz-dk-accent, #ea580c)' },
  payment: { title: 'AR Payment', plural: 'AR Payments', route: null, page: null, mobileModule: null, bg: 'var(--hz-dk-synced-bg, #f0fdf4)', accent: 'var(--hz-dk-synced, #16a34a)' },
  po: { title: 'Purchase Order', plural: 'Purchase Orders', route: (id) => `/scm/purchase-orders/${id}`, page: 'scm.procurement.po', mobileModule: 'mfg-purchase-orders', bg: 'var(--hz-dk-mark-purple, #faf5ff)', accent: 'var(--hz-dk-mark-purple-ink, #9333ea)' },
  grn: { title: 'Goods Receive', plural: 'Goods Receives', route: (id) => `/scm/grns/${id}`, page: 'scm.procurement.grn', mobileModule: 'grns', bg: 'var(--hz-dk-mark-blue, #f0f9ff)', accent: 'var(--hz-dk-mark-blue-ink, #0284c7)' },
  pi: { title: 'Purchase Invoice', plural: 'Purchase Invoices', route: (id) => `/scm/purchase-invoices/${id}`, page: 'scm.procurement.pi', mobileModule: 'purchase-invoices', bg: 'var(--hz-dk-warning-bg, #fefce8)', accent: 'var(--hz-dk-warning-text, #ca8a04)' },
  dr: { title: 'Delivery Return', plural: 'Delivery Returns', route: (id) => `/scm/delivery-returns/${id}`, page: 'scm.sales.returns', mobileModule: 'delivery-returns', bg: 'var(--hz-dk-err-bg, #fef2f2)', accent: 'var(--hz-dk-err, #b91c1c)' },
  pr: { title: 'Purchase Return', plural: 'Purchase Returns', route: (id) => `/scm/purchase-returns/${id}`, page: 'scm.procurement.pr', mobileModule: 'purchase-returns', bg: 'var(--hz-dk-err-bg, #fef2f2)', accent: 'var(--hz-dk-err, #b91c1c)' },
  cso: { title: 'Consignment Order', plural: 'Consignment Orders', route: (id) => `/scm/consignment-orders/${encodeURIComponent(id)}`, page: 'scm.consignment.orders', mobileModule: 'consignment-orders', bg: 'var(--hz-dk-learning-soft, #eef2ff)', accent: 'var(--hz-dk-learning, #4f46e5)' },
  cdo: { title: 'Consignment Note', plural: 'Consignment Notes', route: (id) => `/scm/consignment-notes/${id}`, page: 'scm.consignment.notes', mobileModule: 'consignment-notes', bg: 'var(--hz-dk-primary-soft, #ecfeff)', accent: 'var(--hz-dk-primary-ink, #0891b2)' },
  cdr: { title: 'Consignment Return', plural: 'Consignment Returns', route: (id) => `/scm/consignment-returns/${id}`, page: 'scm.consignment.returns', mobileModule: 'consignment-returns', bg: 'var(--hz-dk-err-bg, #fef2f2)', accent: 'var(--hz-dk-err, #b91c1c)' },
  pco: { title: 'PC Order', plural: 'PC Orders', route: (id) => `/scm/purchase-consignment-orders/${id}`, page: 'scm.consignment.po_orders', mobileModule: 'purchase-consignment-orders', bg: 'var(--hz-dk-mark-purple, #faf5ff)', accent: 'var(--hz-dk-mark-purple-ink, #9333ea)' },
  pcr: { title: 'PC Receive', plural: 'PC Receives', route: (id) => `/scm/purchase-consignment-receives/${id}`, page: 'scm.consignment.po_receives', mobileModule: 'purchase-consignment-receives', bg: 'var(--hz-dk-mark-blue, #f0f9ff)', accent: 'var(--hz-dk-mark-blue-ink, #0284c7)' },
  pcrn: { title: 'PC Return', plural: 'PC Returns', route: (id) => `/scm/purchase-consignment-returns/${id}`, page: 'scm.consignment.po_returns', mobileModule: 'purchase-consignment-returns', bg: 'var(--hz-dk-err-bg, #fef2f2)', accent: 'var(--hz-dk-err, #b91c1c)' },
  st: { title: 'Stock Transfer', plural: 'Stock Transfers', route: (id) => `/scm/stock-transfers/${id}`, page: 'scm.warehouse.transfers', mobileModule: 'stock-transfers', bg: 'var(--hz-dk-surface-2, #f5f5f4)', accent: 'var(--hz-dk-ink-secondary, #57534e)' },
  sa: { title: 'Stock Adjustment', plural: 'Stock Adjustments', route: (id) => `/scm/stock-adjustments/${id}`, page: 'scm.warehouse.adjustments', mobileModule: 'stock-adjustments', bg: 'var(--hz-dk-surface-2, #f5f5f4)', accent: 'var(--hz-dk-ink-secondary, #57534e)' },
  opening: { title: 'No source', plural: 'No source', route: null, page: null, mobileModule: null, bg: 'var(--hz-dk-surface-2, #f8fafc)', accent: 'var(--hz-dk-ink-muted, #64748b)' },
};
