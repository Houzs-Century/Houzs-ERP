import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { formatCaseAddress } from "../scm/shared/assr-case-address";
import { assrMergedPoText } from "../scm/shared/assr-case-pos";
import { assrStageLabel } from "../scm/shared/assr-stage-labels";
import { RESOLUTION_LABEL } from "../routes/assr_print";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as unknown[]).map(obj) : []);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : v === null || v === undefined ? "" : String(v));


const day = (v: unknown): string => {
  const s = str(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.split("-").reverse().join("/") : "-";
};
const orDash = (v: unknown): string => str(v) || "-";

/**
 * A service case's Customer Copy as a PDF (owner 2026-12-14: the AI connector returned the
 * printout as HTML). Built from the case detail the person's own read returned (`GET /api/assr/:id`),
 * with the same fields as the customer variant of `/api/assr-print/:id`: header, customer info, items
 * and the sign-off boxes. Photos are left to get_file.
 */
export function assrCustomerCopyPdf(detail: unknown, printedAt: string): { bytes: Uint8Array; filename: string; pages: number } {
  const d = obj(detail);
  const cs = obj(d.case);
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
  const left = 14;
  const width = 182;
  doc.setFont("helvetica", "bold").setFontSize(16).text("After-Sales Service Request", left, 18);
  doc.setFont("helvetica", "normal").setFontSize(10).text("Customer Copy", left, 24);
  const ref = [`ASSR No. ${orDash(cs.assr_no)}`, str(cs.ref_no) ? `Ref No. ${str(cs.ref_no)}` : ""].filter(Boolean).join("   ");
  doc.setFont("helvetica", "bold").text(ref, left, 30);
  const method = str(cs.resolution_method);
  const status = [`Status: ${assrStageLabel(str(cs.stage)) || "-"}`, method ? `Service: ${RESOLUTION_LABEL[method] ?? method}` : ""].filter(Boolean).join("   ");
  doc.setFont("helvetica", "normal").text(status, left + width, 30, { align: "right" });
  if (str(cs.stage) === "voided" && str(cs.void_reason)) doc.setTextColor(192, 57, 43).text(`Voided: ${str(cs.void_reason)}`, left, 36).setTextColor(0, 0, 0);

  const pairs: [string, string][] = [
    ["Sales Agent", orDash(cs.sales_agent)],
    ["Request Date", day(cs.complained_date)],
    ["Category", orDash(str(cs.service_category) || str(cs.issue_category))],
    ["Customer Name", orDash(cs.customer_name)],
    ["HP", orDash(cs.phone)],
    ["PO No", orDash(assrMergedPoText(cs))],
    ["SO No", orDash(cs.doc_no)],
    ["Delivered Date", day(cs.do_date)],
    ["Inspection Date", day(cs.sched_inspection_date)],
    ["Pickup Date", day(cs.sched_pickup_date)],
    ["Delivery Date", day(cs.sched_delivery_date)],
    ["Address", orDash(formatCaseAddress({ ...cs, ...obj(d.address) } as Parameters<typeof formatCaseAddress>[0]))],
    ["Problem", orDash(cs.complaint_issue)],
  ];
  autoTable(doc, {
    startY: 40,
    head: [["Customer Info", ""]],
    body: pairs,
    theme: "grid",
    styles: { fontSize: 9, cellPadding: 1.6 },
    headStyles: { fillColor: [40, 40, 40] },
    columnStyles: { 0: { cellWidth: 40, fontStyle: "bold" } },
    margin: { left, right: 14 },
  });
  const items = arr(d.items);
  const lastY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120;
  autoTable(doc, {
    startY: lastY + 6,
    head: [["No", "Item", "Set", "Ctn", "Remark (if any)"]],
    body: items.length
      ? items.map((it, i) => [String(i + 1), [str(it.item_code), str(it.item_description)].filter(Boolean).join(" - "), str(it.qty) || "1", str(it.qty_carton) || "1", str(it.remark) || (i === 0 ? str(cs.action_remark) : "")])
      : [["", "No items", "", "", ""]],
    theme: "grid",
    styles: { fontSize: 9, cellPadding: 1.6 },
    headStyles: { fillColor: [40, 40, 40] },
    columnStyles: { 0: { cellWidth: 10 }, 2: { cellWidth: 12 }, 3: { cellWidth: 12 } },
    margin: { left, right: 14 },
  });
  let y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? lastY + 30) + 10;
  if (y > 240) {
    doc.addPage();
    y = 20;
  }
  doc.setFont("helvetica", "bold").setFontSize(10).text("Acknowledgement & Sign-off", left, y);
  const box = (x: number, title: string, lines: string[]) => {
    doc.rect(x, y + 3, 88, 42);
    doc.setFont("helvetica", "bold").setFontSize(9).text(title, x + 3, y + 9);
    doc.setFont("helvetica", "normal").setFontSize(8);
    lines.forEach((l, i) => doc.text(`[ ] ${l}`, x + 3, y + 15 + i * 5, { maxWidth: 82 }));
    doc.text("Signature / Name / Date", x + 3, y + 41);
  };
  box(left, "Customer", ["I confirm the reported issue and details above are correct.", "I have received the serviced / replaced item in good condition."]);
  box(left + 94, "Warehouse", ["Goods inspected and received in good condition.", "Service / repair completed per the plan above."]);
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p).setFont("helvetica", "normal").setFontSize(7).text(`Printed ${printedAt}  -  page ${p} of ${pages}`, left, 290);
  }
  const no = (str(cs.assr_no) || "case").replace(/[^A-Za-z0-9._-]+/g, "-");
  return { bytes: new Uint8Array(doc.output("arraybuffer")), filename: `${no}-customer-copy.pdf`, pages };
}
