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
  so: { title: 'Sales Order', plural: 'Sales Orders', route: (id) => `/scm/sales-orders/${encodeURIComponent(id)}`, page: 'scm.sales.orders', mobileModule: null, bg: '#eef2ff', accent: '#4f46e5' },
  do: { title: 'Delivery Order', plural: 'Delivery Orders', route: (id) => `/scm/delivery-orders/${id}`, page: 'scm.sales.delivery', mobileModule: 'delivery-orders-mfg', bg: '#ecfeff', accent: '#0891b2' },
  si: { title: 'Sales Invoice', plural: 'Sales Invoices', route: (id) => `/scm/sales-invoices/${id}`, page: 'scm.sales.invoices', mobileModule: 'sales-invoices', bg: '#fff7ed', accent: '#ea580c' },
  payment: { title: 'AR Payment', plural: 'AR Payments', route: null, page: null, mobileModule: null, bg: '#f0fdf4', accent: '#16a34a' },
  po: { title: 'Purchase Order', plural: 'Purchase Orders', route: (id) => `/scm/purchase-orders/${id}`, page: 'scm.procurement.po', mobileModule: 'mfg-purchase-orders', bg: '#faf5ff', accent: '#9333ea' },
  grn: { title: 'Goods Receive', plural: 'Goods Receives', route: (id) => `/scm/grns/${id}`, page: 'scm.procurement.grn', mobileModule: 'grns', bg: '#f0f9ff', accent: '#0284c7' },
  pi: { title: 'Purchase Invoice', plural: 'Purchase Invoices', route: (id) => `/scm/purchase-invoices/${id}`, page: 'scm.procurement.pi', mobileModule: 'purchase-invoices', bg: '#fefce8', accent: '#ca8a04' },
  dr: { title: 'Delivery Return', plural: 'Delivery Returns', route: (id) => `/scm/delivery-returns/${id}`, page: 'scm.sales.returns', mobileModule: 'delivery-returns', bg: '#fef2f2', accent: '#b91c1c' },
  pr: { title: 'Purchase Return', plural: 'Purchase Returns', route: (id) => `/scm/purchase-returns/${id}`, page: 'scm.procurement.pr', mobileModule: 'purchase-returns', bg: '#fef2f2', accent: '#b91c1c' },
  cso: { title: 'Consignment Order', plural: 'Consignment Orders', route: (id) => `/scm/consignment-orders/${encodeURIComponent(id)}`, page: 'scm.consignment.orders', mobileModule: 'consignment-orders', bg: '#eef2ff', accent: '#4f46e5' },
  cdo: { title: 'Consignment Note', plural: 'Consignment Notes', route: (id) => `/scm/consignment-notes/${id}`, page: 'scm.consignment.notes', mobileModule: 'consignment-notes', bg: '#ecfeff', accent: '#0891b2' },
  cdr: { title: 'Consignment Return', plural: 'Consignment Returns', route: (id) => `/scm/consignment-returns/${id}`, page: 'scm.consignment.returns', mobileModule: 'consignment-returns', bg: '#fef2f2', accent: '#b91c1c' },
  pco: { title: 'PC Order', plural: 'PC Orders', route: (id) => `/scm/purchase-consignment-orders/${id}`, page: 'scm.consignment.po_orders', mobileModule: 'purchase-consignment-orders', bg: '#faf5ff', accent: '#9333ea' },
  pcr: { title: 'PC Receive', plural: 'PC Receives', route: (id) => `/scm/purchase-consignment-receives/${id}`, page: 'scm.consignment.po_receives', mobileModule: 'purchase-consignment-receives', bg: '#f0f9ff', accent: '#0284c7' },
  pcrn: { title: 'PC Return', plural: 'PC Returns', route: (id) => `/scm/purchase-consignment-returns/${id}`, page: 'scm.consignment.po_returns', mobileModule: 'purchase-consignment-returns', bg: '#fef2f2', accent: '#b91c1c' },
  st: { title: 'Stock Transfer', plural: 'Stock Transfers', route: (id) => `/scm/stock-transfers/${id}`, page: 'scm.warehouse.transfers', mobileModule: 'stock-transfers', bg: '#f5f5f4', accent: '#57534e' },
  sa: { title: 'Stock Adjustment', plural: 'Stock Adjustments', route: (id) => `/scm/stock-adjustments/${id}`, page: 'scm.warehouse.adjustments', mobileModule: 'stock-adjustments', bg: '#f5f5f4', accent: '#57534e' },
  opening: { title: 'No source', plural: 'No source', route: null, page: null, mobileModule: null, bg: '#f8fafc', accent: '#64748b' },
};
