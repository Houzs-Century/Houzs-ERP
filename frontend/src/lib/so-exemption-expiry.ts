export type SoExemptionExpiryHeader = {
  sales_exemption_expiry?: string | null;
  ac_sales_exemption_expiry?: string | null;
  customer_delivery_date?: string | null;
};

/** The "Sales Exemption Expiry Date" cell: the SO's current Delivery Date (owner 2026-12-15), else the stored date, else the AutoCount book's. */
export function soExemptionExpiryOf(header: SoExemptionExpiryHeader | null | undefined): string | null {
  return header?.customer_delivery_date || header?.sales_exemption_expiry || header?.ac_sales_exemption_expiry || null;
}
