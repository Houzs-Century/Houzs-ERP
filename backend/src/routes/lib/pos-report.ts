import { fmtSen } from "../../scm/shared/format";
import { aggregateSales, reportRows, summaryCsv, type ReportSale, type ReportTotals } from "../../scm/shared/pos-report";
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

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function block(rows: (string | number)[][], firstCell: string, limit = Infinity): string {
  const start = rows.findIndex((r) => r[0] === firstCell);
  if (start < 0) return "";
  const body: (string | number)[][] = [];
  for (let i = start + 1; i < rows.length && rows[i].length > 0 && body.length < limit; i += 1) body.push(rows[i]);
  const head = rows[start];
  return `<table cellpadding="4" style="border-collapse:collapse;font-size:13px"><tr>${head.map((h) => `<th align="left" style="border-bottom:1px solid #ccc">${esc(String(h))}</th>`).join("")}</tr>${body.map((r) => `<tr>${r.map((c) => `<td>${esc(String(c))}</td>`).join("")}</tr>`).join("")}</table>`;
}

export function summaryHtml(eventName: string, t: ReportTotals): string {
  const rows = reportRows(eventName, t);
  return `<div style="font-family:Arial,sans-serif;color:#222">
<h2 style="margin:0 0 8px">POS summary · ${esc(eventName)}</h2>
<p><b>${t.bills}</b> bills · net sales <b>${fmtSen(t.net_sen)}</b> · discount ${fmtSen(t.discount_sen)} · SST ${fmtSen(t.sst_sen)} · void ${t.void_count} (${fmtSen(t.void_sen)}) · return ${t.return_count} (${fmtSen(t.return_sen)}) · FOC units ${t.foc_units}</p>
<h3>By payment method</h3>${block(rows, "By payment method")}
<h3>By salesman</h3>${block(rows, "By salesman")}
<h3>Per terminal</h3>${block(rows, "By terminal")}
<h3>Top 10 items</h3>${block(rows, "By item", 10)}
<p style="color:#777;font-size:12px">The attached CSV opens in Excel with every table above, the by-day split, the full item list and the void / return lists.</p></div>`;
}
