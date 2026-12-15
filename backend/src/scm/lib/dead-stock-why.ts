// ----------------------------------------------------------------------------
// Why a dead piece is dead (owner 2026-12-15). Read from the piece's own
// history only; when nothing proves a cause the answer is "Unknown", never a
// guess. Each cause names the documents that prove it.
// ----------------------------------------------------------------------------

export type WhyDoc = { type: 'SO' | 'PO' | 'GRN' | 'DR' | 'ST' | 'SA' | 'STK'; no: string; id: string | null };
export type WhyCause =
  | 'SO cancelled' | 'SO spec changed' | 'SO qty reduced' | 'GRN over-received' | 'Stock take found'
  | 'Adjustment found' | 'Customer return' | 'Display piece back' | 'Stock PO with no order' | 'No variant' | 'Unknown'
  | 'Opening stock from AutoCount (before the ERP)';
export type DeadWhy = { cause: WhyCause; docs: WhyDoc[] };

/** What the piece's history says, gathered by the route. */
export type WhyEvidence = {
  lacksVariant: boolean;
  sourceDocType: string | null;
  sourceDocNo: string | null;
  sourceDocId: string | null;
  transferFromDisplay: boolean;
  po: null | {
    poNo: string; poId: string | null; qty: number; receivedQty: number;
    soLine: null | { docNo: string; cancelled: boolean; docClosed: boolean; sameVariant: boolean; qty: number };
    hasSoLink: boolean;
  };
};

const DR_TYPES = new Set(['DR', 'CS_DR', 'DELIVERY_RETURN']);

/** PURE. The causes the evidence proves, strongest first; at least one entry. */
export function deadWhy(e: WhyEvidence): DeadWhy[] {
  const out: DeadWhy[] = [];
  const t = (e.sourceDocType ?? '').toUpperCase();
  const src = (type: WhyDoc['type']): WhyDoc[] => (e.sourceDocNo ? [{ type, no: e.sourceDocNo, id: e.sourceDocId }] : []);
  if (t === 'AC_CUTOVER') out.push({ cause: 'Opening stock from AutoCount (before the ERP)', docs: [] });
  if (t === 'STOCK_TAKE') out.push({ cause: 'Stock take found', docs: src('STK') });
  if (t === 'ADJUSTMENT') out.push({ cause: 'Adjustment found', docs: src('SA') });
  if (DR_TYPES.has(t)) out.push({ cause: 'Customer return', docs: src('DR') });
  if (t === 'STOCK_TRANSFER' && e.transferFromDisplay) out.push({ cause: 'Display piece back', docs: src('ST') });
  const po = e.po;
  if (po) {
    const poDoc: WhyDoc = { type: 'PO', no: po.poNo, id: po.poId };
    const so = po.soLine;
    if (so && (so.cancelled || so.docClosed)) out.push({ cause: 'SO cancelled', docs: [{ type: 'SO', no: so.docNo, id: null }, poDoc] });
    else if (so && !so.sameVariant) out.push({ cause: 'SO spec changed', docs: [{ type: 'SO', no: so.docNo, id: null }, poDoc] });
    else if (so && so.qty < po.qty) out.push({ cause: 'SO qty reduced', docs: [{ type: 'SO', no: so.docNo, id: null }, poDoc] });
    if (po.receivedQty > po.qty) out.push({ cause: 'GRN over-received', docs: [poDoc] });
    if (!po.hasSoLink) out.push({ cause: 'Stock PO with no order', docs: [poDoc] });
  }
  if (e.lacksVariant) out.push({ cause: 'No variant', docs: [] });
  return out.length ? out : [{ cause: 'Unknown', docs: [] }];
}
