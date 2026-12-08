import type { PdfAction } from '../vendor/scm/lib/pdf-common';
import { fetchPrintBundle, renderPrintBundle } from './printDocumentPdf';

export const PCR_PDF_TITLE = 'CONSIGNMENT RECEIVE';

/**
 * Print several PC Receives the way the GRN list prints GRNs: one receive as its
 * own PDF, several as one combined PDF or one file each.
 */
export async function printPcReceives(
  rows: ReadonlyArray<{ id: string; receive_number: string }>,
  action: PdfAction,
  how: 'one' | 'many',
  fileDate: string,
): Promise<void> {
  const targets = rows.map((r) => ({ doc: 'pcr' as const, docNo: r.receive_number, key: r.id }));
  if (targets.length === 0) return;
  if (targets.length === 1 || how === 'many') {
    for (const t of targets) await renderPrintBundle(t, await fetchPrintBundle(t), action);
    return;
  }
  const bundles = [];
  for (const t of targets) bundles.push(await fetchPrintBundle(t));
  const { generateCombinedGrnPdf } = await import('../vendor/scm/lib/grn-pdf');
  type Docs = Parameters<typeof generateCombinedGrnPdf>[0];
  await generateCombinedGrnPdf(bundles as unknown as Docs, {
    fileName: `consignment-receives-${fileDate}.pdf`, docTitle: PCR_PDF_TITLE, docNoLabel: 'Receive No', action,
  });
}
