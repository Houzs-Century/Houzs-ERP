import { deliverPdf, deliverPdfBlob, safeName, type PdfAction } from './pdf-common';
import type { CreditNoteDetail } from './credit-note-queries';
import { PDF_COMPRESS } from '../../../../../shared/src/vendor/scm/lib/pdf-options';
import {
  drawCreditNoteInto,
  knockedOffOf as knockedOffOfDetail,
  type AutoTable,
  type CreditNoteKnockedOff,
  type CreditNotePdfHeader,
  type CreditNotePdfLine,
} from '../../../../../shared/src/vendor/scm/lib/credit-note-pdf-render';

export {
  drawCreditNoteInto as renderCreditNoteInto,
  type CreditNoteKnockedOff,
  type CreditNoteKnockOffSource,
  type CreditNotePdfHeader,
  type CreditNotePdfLine,
} from '../../../../../shared/src/vendor/scm/lib/credit-note-pdf-render';

/** The KNOCKED OFF AGAINST block off a note's detail read (shared/.../credit-note-pdf-render.ts). */
export const knockedOffOf = (d: Pick<CreditNoteDetail, 'note' | 'allocations' | 'depositPaper' | 'closedInvoice'>): CreditNoteKnockedOff | null => knockedOffOfDetail(d);

const load = async (): Promise<{ jsPDF: typeof import('jspdf').jsPDF; autoTable: AutoTable }> => {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  return { jsPDF, autoTable };
};

export async function generateCreditNotePdf(
  h: CreditNotePdfHeader,
  lines: CreditNotePdfLine[],
  accountName: (code: string) => string | null,
  opts?: { action?: PdfAction; knockedOff?: CreditNoteKnockedOff | null },
): Promise<void> {
  const { jsPDF, autoTable } = await load();
  const doc = new jsPDF({ ...PDF_COMPRESS, unit: 'mm', format: 'a4' });
  drawCreditNoteInto(doc, autoTable, h, lines, accountName, opts?.knockedOff ?? null);
  deliverPdf(doc, `${h.note_number}-${safeName(h.party_name ?? h.kind)}.pdf`, opts?.action);
}

/** Several notes as ONE document, each starting on a fresh page, in the order given. */
export async function generateCreditNotesPdf(
  items: Array<{ header: CreditNotePdfHeader; lines: CreditNotePdfLine[]; knockedOff?: CreditNoteKnockedOff | null }>,
  accountName: (code: string) => string | null,
  opts?: { action?: PdfAction },
): Promise<void> {
  if (items.length === 0) return;
  const { jsPDF, autoTable } = await load();
  const doc = new jsPDF({ ...PDF_COMPRESS, unit: 'mm', format: 'a4' });
  items.forEach((it, i) => {
    if (i > 0) doc.addPage();
    drawCreditNoteInto(doc, autoTable, it.header, it.lines, accountName, it.knockedOff ?? null);
  });
  deliverPdfBlob(doc.output('blob'), 'credit-notes.pdf', opts?.action ?? 'save');
}
