import type { PdfAction } from '../vendor/scm/lib/pdf-common';
import { fetchPrintBundle, renderPrintBundle } from './printDocumentPdf';

export const PCR_PDF_TITLE = 'CONSIGNMENT RECEIVE';

const targetOf = (r: { id: string; receive_number: string }) => ({ doc: 'pcr' as const, docNo: r.receive_number, key: r.id });

/** Each PC Receive as its own PDF, the way its detail page prints it. */
export async function printPcReceivesSeparately(rows: ReadonlyArray<{ id: string; receive_number: string }>, action: PdfAction): Promise<void> {
  for (const r of rows) {
    const t = targetOf(r);
    await renderPrintBundle(t, await fetchPrintBundle(t), action);
  }
}

/** The GRN-shaped bundles a combined Consignment Receive PDF is made from. */
export async function pcReceiveBundles(rows: ReadonlyArray<{ id: string; receive_number: string }>) {
  const out = [];
  for (const r of rows) out.push(await fetchPrintBundle(targetOf(r)));
  return out;
}
