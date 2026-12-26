import { aggregateSales, summaryCsv, type ReportSale, type ReportTotals } from "../../scm/shared/pos-report";
import { posReceiptStatusLabel, type PosReceiptStatus } from "../../scm/shared/pos-vocabulary";

export { aggregateSales, summaryCsv };
export type { ReportSale, ReportTotals };

export type ReportBill = {
  uuid: string; receipt_no: string; sold_at: string; terminal_code: string; cashier_name: string | null; salesman_name: string | null;
  status: PosReceiptStatus; total_sen: number;
  payments: { method: string; amount_sen: number }[];
  lines: { item_code: string; description: string; qty: number; is_foc: boolean; amount_sen: number }[];
};

/** The receipts behind the Sales Report totals, newest first, each with its
 *  receipt number: the number printed on the customer's receipt and written on
 *  the stock movements, so a figure on the report can be traced to its bills.
 *  Void and return receipts are listed too, under their own status. */
export function reportBills(sales: readonly ReportSale[]): ReportBill[] {
  return [...sales]
    .sort((a, b) => (a.sold_at < b.sold_at ? 1 : a.sold_at > b.sold_at ? -1 : b.receipt_no.localeCompare(a.receipt_no)))
    .map((s) => ({
      uuid: s.uuid, receipt_no: s.receipt_no, sold_at: s.sold_at, terminal_code: s.terminal_code, cashier_name: s.cashier_name, salesman_name: s.salesman_name,
      status: posReceiptStatusLabel(s), total_sen: s.total_sen,
      payments: s.payments.map((p) => ({ method: p.method, amount_sen: p.amount_sen })),
      lines: s.lines.map((l) => ({ item_code: l.item_code, description: l.description, qty: l.qty, is_foc: l.is_foc, amount_sen: l.amount_sen })),
    }));
}
