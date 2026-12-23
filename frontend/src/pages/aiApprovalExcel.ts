import { fieldText, plainText, valueText } from "./aiApprovalWords";
import type { ApprovalItem } from "./AiConnectorApprovals";

/** `Row 1 HC-SO-1: field`, `Step 2 41: field`, and `Step 1: field` for a step that opens a record and has no id yet. */
export const ROW = /^(?:Row|Step) (\d+)(?: ([^:]*?))?: ([\s\S]*)$/;

/** A bulk change as sheet rows, header first: one line per changed field, with each row's result once it ran. */
export function bulkSheetRows(it: Pick<ApprovalItem, "pairs" | "bulk">): (string | number)[][] {
  const results = new Map((it.bulk?.rows ?? []).map((r) => [r.row, r]));
  const withResult = results.size > 0;
  return [
    [it.bulk?.job ? "Step" : "Row", "Record", "Field", "Before", "After", ...(withResult ? ["Result"] : [])],
    ...it.pairs.map((p) => {
      const m = ROW.exec(p.field);
      const no = m ? Number(m[1]) : 0;
      const r = results.get(no);
      return [no || "", m?.[2] ?? "", fieldText(m?.[3] ?? p.field), valueText(p.field, p.before), valueText(p.field, p.after), ...(withResult ? [r ? (r.ok ? "Done" : plainText(r.text)) : "Not run"] : [])];
    }),
  ];
}

/** Downloads a bulk change as an Excel file; the spreadsheet code loads only at the click. */
export async function downloadBulkExcel(it: ApprovalItem): Promise<void> {
  const XLSX = await import("../lib/xlsx-runtime");
  const ws = XLSX.utils.aoa_to_sheet(bulkSheetRows(it));
  ws["!cols"] = [{ wch: 6 }, { wch: 24 }, { wch: 28 }, { wch: 32 }, { wch: 32 }, { wch: 40 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, it.bulk?.job ? "AI job" : "AI bulk change");
  const name = it.title.replace(/[^\w -]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || (it.bulk?.job ? "AI job" : "AI bulk change");
  XLSX.writeFileXLSX(wb, `${name}.xlsx`);
}
