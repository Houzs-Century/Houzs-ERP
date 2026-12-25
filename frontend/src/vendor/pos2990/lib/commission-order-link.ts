/** ERP stand-in for 2990's POS lib/commission-order-link.ts: from the ERP's
 *  copy of the Commission report, an order opens on the ERP's own order page. */
export const commissionOrderHref = (docNo: string): string =>
  `/scm/sales-orders/${encodeURIComponent(docNo)}`;
