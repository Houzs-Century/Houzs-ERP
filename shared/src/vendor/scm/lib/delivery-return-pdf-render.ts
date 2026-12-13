import {
  orderSofaModuleRowsWithinBuilds,
  sortSoLinesByGroupRank,
} from '@2990s/shared/so-line-display';
import { formatPhone } from '@2990s/shared/phone';
import { docPageLabel, COMPANY, DOC_TABLE_HEAD_STYLES, DOC_TABLE_STYLES, drawHeader, drawInfoColumns, drawSignatureBoxes, ensurePdfCjkFont, fmtRm, fmtDocDate } from './pdf-core';
import { billToBlock } from './pdf-party-blocks';
import { docVariantLine, type SupplierDocLoaders } from './supplier-doc-data-core';
import { stripBookText } from './book-text';
/* The status WORD comes from the one home for it, never from a caser here:
   what this document prints and what the screen shows must be the same word.
   docs/modules/document-status-vocabulary.md §1. */
import { statusLabel } from './status-pill';

/** The DR's print-time reads, injected so the browser and the Worker (AI Connector get_pdf) draw the same page. */
export type DrPdfSources = {
  customerFabricMaps: SupplierDocLoaders['loadCustomerFabricMaps'];
};

export type DrHeader = {
  return_number: string; status: string; return_date: string;
  debtor_code: string | null; debtor_name: string;
  reason: string | null; refund_sen: number; notes: string | null;
  delivery_order_id: string | null; sales_invoice_id: string | null;
  address1?: string | null; address2?: string | null;
  city?: string | null; state?: string | null; postcode?: string | null;
  phone?: string | null; email?: string | null;
  customer_state?: string | null;
};
export type DrItem = {
  item_code: string; description: string | null;
  qty_returned: number; condition: string | null;
  unit_price_sen: number; refund_sen: number;
  item_group?: string | null;
  variants?: Record<string, unknown> | null;
};

export type DrOpts = { docTitle?: string; docNoLabel?: string; amountLabel?: string; totalLabel?: string };

export async function drawDeliveryReturnInto(
  doc: import('jspdf').jsPDF,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jspdf-autotable's default export, passed in so this module stays loader-free
  autoTable: any,
  sources: DrPdfSources,
  header: DrHeader,
  items: DrItem[],
  opts?: DrOpts,
): Promise<void> {
  await ensurePdfCjkFont(doc, [header, items]);

  const startPage = doc.getNumberOfPages();
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 14;

  let y = drawHeader(doc, {
    docTitle: opts?.docTitle ?? 'DELIVERY RETURN',
    docNo: { label: opts?.docNoLabel ?? 'DR No', value: header.return_number },
    rightMeta: [
      { label: 'Date', value: fmtDocDate(header.return_date) },
    ],
  });

  const statusText = statusLabel('dr', header.status);
  const addressValue = [
    header.address1,
    header.address2,
    [header.postcode, header.city, header.state ?? header.customer_state]
      .map((s) => (typeof s === 'string' ? s.trim() : ''))
      .filter(Boolean)
      .join(' '),
  ]
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter(Boolean)
    .join(', ');
  y = drawInfoColumns(doc, y,
    billToBlock({
      name: header.debtor_name,
      code: header.debtor_code,
      address: addressValue,
      phone: header.phone ? formatPhone(header.phone) : null,
      email: header.email,
      extras: [['Reason', header.reason]],
      note: header.notes,
    }, { title: 'FROM CUSTOMER' }),
    {
      title: 'RETURN DETAILS',
      rows: [
        [opts?.docNoLabel ?? 'DR No', header.return_number],
        ['Date', fmtDocDate(header.return_date)],
        ['Status', statusText],
      ],
    },
  );

  const fabric = await sources.customerFabricMaps(items);
  const orderedItems = orderSofaModuleRowsWithinBuilds(
    sortSoLinesByGroupRank(items, (r) => r.item_group as string | null | undefined),
  );
  const rows = orderedItems.map((it, idx) => [
    String(idx + 1),
    it.item_code,
    stripBookText([it.description, docVariantLine(it, fabric.ext, fabric.desc)].filter(Boolean).join('\n')) || '—',
    String(it.qty_returned),
    it.condition ?? '—',
    fmtRm(it.unit_price_sen),
    fmtRm(it.refund_sen),
  ]);
  autoTable(doc, {
    startY: y,
    head: [['#', 'Item', 'Description', 'Qty', 'Condition', 'Unit Price', opts?.amountLabel ?? 'Refund']],
    body: rows,
    theme: 'plain',
    rowPageBreak: 'avoid',
    styles: { ...DOC_TABLE_STYLES, fontSize: 8.5 },
    headStyles: DOC_TABLE_HEAD_STYLES,
    columnStyles: {
      0: { cellWidth: 8, halign: 'right' },
      1: { cellWidth: 24 },
      2: { cellWidth: 60 },
      3: { cellWidth: 14, halign: 'right' },
      4: { cellWidth: 22 },
      5: { cellWidth: 24, halign: 'right' },
      6: { cellWidth: 26, halign: 'right' },
    },
    margin: { left: margin, right: margin },
  });
  const lastY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 6;

  const totalsX = pageW - margin - 70;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
  doc.text(opts?.totalLabel ?? 'TOTAL REFUND', totalsX, lastY + 2);
  doc.text(fmtRm(header.refund_sen), pageW - margin, lastY + 2, { align: 'right' });

  const ty = drawSignatureBoxes(doc, lastY + 12, 'Customer Confirms Return', `${COMPANY.name} Received By`);

  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(110);
  doc.text('Note: By signing above, both parties confirm the return of the items listed above.', margin, ty);
  doc.setTextColor(0);

  const pageCount = doc.getNumberOfPages();
  for (let p = startPage; p <= pageCount; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(110);
    doc.text(header.return_number, margin, 290);
    doc.text(`${COMPANY.portalLabel} · ${fmtDocDate(header.return_date)}`, pageW / 2, 290, { align: 'center' });
    doc.text(docPageLabel(p, startPage, pageCount), pageW - margin, 290, { align: 'right' });
    doc.setTextColor(0);
  }
}

type Json = Record<string, unknown>;

/** The DR generator takes a shape the DR record is not stored in, so the map is
 *  written once here and the Delivery Returns list's batch export calls it too.
 *  Migration 0102 put the DO-clone address block on the record; the printout
 *  ignored it until the owner's UI audit (Item #9), which is why every address
 *  field is threaded rather than left to a default. */
export function deliveryReturnPdfBundle(data: {
  deliveryReturn?: Json | null;
  items?: Json[] | null;
}): { header: DrHeader; items: DrItem[] } {
  const h = data.deliveryReturn ?? {};
  return {
    header: {
      return_number: h.return_number as string,
      status: h.status as string,
      return_date: h.return_date as string,
      debtor_code: (h.debtor_code as string | null) ?? null,
      debtor_name: h.debtor_name as string,
      reason: (h.reason as string | null) ?? null,
      refund_sen: h.local_total_sen as number,
      notes: ((h.note as string | null) ?? (h.notes as string | null)) ?? null,
      delivery_order_id: (h.delivery_order_id as string | null) ?? null,
      sales_invoice_id: null,
      address1: (h.address1 as string | null) ?? null,
      address2: (h.address2 as string | null) ?? null,
      city: (h.city as string | null) ?? null,
      state: (h.customer_state as string | null) ?? (h.state as string | null) ?? null,
      postcode: (h.postcode as string | null) ?? null,
      phone: (h.phone as string | null) ?? null,
      email: (h.email as string | null) ?? null,
    },
    items: (data.items ?? []).map((it) => ({
      item_code: it.item_code as string,
      description: (it.description as string | null) ?? null,
      qty_returned: it.qty_returned as number,
      condition: (it.condition as string | null) ?? null,
      unit_price_sen: it.unit_price_sen as number,
      refund_sen: it.line_total_sen as number,
    })),
  };
}
