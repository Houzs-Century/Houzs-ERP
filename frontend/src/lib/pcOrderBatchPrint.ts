import type { PdfAction } from '../vendor/scm/lib/pdf-common';
import { fetchPrintBundle, renderPrintBundle } from './printDocumentPdf';

export const PCO_PDF_TITLE = 'PURCHASE CONSIGNMENT ORDER';

type PcoRef = { id: string; pc_number: string };

const targetOf = (r: PcoRef) => ({ doc: 'pco' as const, docNo: r.pc_number, key: r.id });

/** Each P/CO as its own PDF, the way its detail page prints it. */
export async function printPcOrdersSeparately(rows: ReadonlyArray<PcoRef>, action: PdfAction): Promise<void> {
  for (const r of rows) {
    const t = targetOf(r);
    await renderPrintBundle(t, await fetchPrintBundle(t), action);
  }
}

/** The purchase-order-shaped docs a combined Purchase Consignment Order PDF is made from. */
export async function pcOrderDocs(rows: ReadonlyArray<PcoRef>) {
  const out = [];
  for (const r of rows) {
    const { header, items } = await fetchPrintBundle(targetOf(r));
    out.push({ header, items, purchaseLocation: (header.purchase_location_name as string | null) ?? null });
  }
  return out;
}
