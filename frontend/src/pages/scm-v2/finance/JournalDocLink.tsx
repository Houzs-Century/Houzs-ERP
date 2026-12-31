import type { ReactNode } from 'react';
import { noteReturn } from '../../../lib/returnState';
import type { Column } from '../../../components/DataTable';
import type { JournalDocument } from '../../../vendor/scm/lib/journal-refs';
import type { LedgerLine } from '../../../vendor/scm/lib/ledger-queries';
import { moneyInDocHref } from '../money-in/moneyInDocs';
import st from '../reports/Statement.module.css';
import { FinanceDocLink, financeDocHref } from './FinanceDocLink';

/** Where an entry's document opens: Money out's and Money in's through their own homes. */
export function journalDocumentHref(d: Pick<JournalDocument, 'kind' | 'id'>): string {
  switch (d.kind) {
    case 'SI': return moneyInDocHref('salesInvoice', d.id);
    case 'DI': return moneyInDocHref('depositInvoice', d.id);
    case 'RCT': return moneyInDocHref('sundry', d.id);
    case 'ODR': return moneyInDocHref('debtorReceipt', d.id);
    case 'ODB': return moneyInDocHref('debtorBill', d.id);
    case 'NOTE': return moneyInDocHref('note', d.id);
    case 'SUPPLIER_NOTE': return `/scm/supplier-notes/${encodeURIComponent(d.id)}`;
    case 'SO': return `/scm/sales-orders/${encodeURIComponent(d.id)}`;
    default: return financeDocHref(d.kind, d.id);
  }
}

/** An order as a document: its page goes by its number. */
export const orderDocument = (no: string): JournalDocument => ({ kind: 'SO', id: no, number: no });

/** A document's number in the lines behind a report's figure (owner 2026-12-29: 点那个pi和pv打开看是什么，然后退回也是退回从哪里打开):
 *  it opens the document's page, and Back finds the report as it stood. */
export const JournalDocLink = ({ doc }: { doc: JournalDocument }) => (
  <FinanceDocLink to={journalDocumentHref(doc)} onOpen={noteReturn}>{doc.number}</FinanceDocLink>
);

/** Under a detail whose documents were not read: its numbers print and open nothing. */
export const DocumentsUnread = () => (
  <p className={st.linesState}>The documents behind these entries were not read, so their numbers do not open. Close the detail and open it again to read them.</p>
);

type RefCell = { text: string; node: ReactNode };
function refCells(l: LedgerLine): { ref1: RefCell; ref2: RefCell } {
  const plain = (text: string | null): RefCell => ({ text: text ?? '', node: text ?? '—' });
  if (!l.document) return { ref1: plain(l.doc), ref2: plain(l.doc2) };
  const link: RefCell = { text: l.document.number, node: <JournalDocLink doc={l.document} /> };
  return l.doc2 === l.document.number ? { ref1: plain(l.doc), ref2: link } : { ref1: link, ref2: plain(l.doc2) };
}
/** A ledger line's Ref. 1 and Ref. 2: the one that is its document's number opens it; where neither is, Ref. 1 prints that number. */
export const REF_COLUMNS: Readonly<Record<'ref1' | 'ref2', Column<LedgerLine>>> = {
  ref1: { key: 'ref1', label: 'Ref. 1', getValue: (l) => refCells(l).ref1.text, render: (l) => refCells(l).ref1.node },
  ref2: { key: 'ref2', label: 'Ref. 2', getValue: (l) => refCells(l).ref2.text, render: (l) => refCells(l).ref2.node },
};
