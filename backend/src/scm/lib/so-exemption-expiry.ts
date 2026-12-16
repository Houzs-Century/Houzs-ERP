export function soExemptionExpiryOf(header: {
  sales_exemption_expiry: string | null | undefined;
  ac_sales_exemption_expiry: string | null | undefined;
  customer_delivery_date: string | null | undefined;
}): string | null {
  return header.customer_delivery_date || header.sales_exemption_expiry || header.ac_sales_exemption_expiry || null;
}
