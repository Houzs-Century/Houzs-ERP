// Owner 2026-12-03: a PO or SO spec change asks about the linked document and
// says the goods will not match if it is not changed. The server decides
// (backend/src/scm/lib/linked-doc-spec.ts); these read its 409 answers.

export type LinkedSoLine = {
  soItemId: string;
  soDocNo: string;
  itemCode: string;
  description: string | null;
  link: 'direct' | 'allocation';
  soSpec: string;
  poSpec: string;
  canUpdate: boolean;
  blockedReason: string | null;
};

export type LinkedSoRefusal = {
  error: 'linked_so_variant_differs' | 'linked_so_not_updatable';
  message: string;
  lines: LinkedSoLine[];
};

export type LinkedSoDecision = 'update' | 'keep';

export type LinkedPoLine = {
  soItemId: string;
  itemCode: string;
  description: string | null;
  poNumber: string;
  link: 'direct' | 'allocation';
  receivedQty: number;
  grnNumbers: string[];
  willFollow: boolean;
};

export type LinkedPoRefusal = {
  error: 'linked_po_lines_affected';
  mismatch: boolean;
  message: string;
  lines: LinkedPoLine[];
};

const parseJson = (raw: string | null | undefined): Record<string, unknown> | null => {
  if (!raw) return null;
  const start = raw.indexOf('{');
  if (start < 0) return null;
  try {
    const j = JSON.parse(raw.slice(start)) as unknown;
    return j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** The PO line PATCH's linked-SO refusal, from an error's raw `body`, or null. */
export function parseLinkedSoRefusal(raw: string | null | undefined): LinkedSoRefusal | null {
  const j = parseJson(raw);
  if (!j || (j.error !== 'linked_so_variant_differs' && j.error !== 'linked_so_not_updatable')) return null;
  if (!Array.isArray(j.lines)) return null;
  return { error: j.error, message: String(j.message ?? ''), lines: j.lines as LinkedSoLine[] };
}

/** The amendment submit's linked-PO refusal, from a raw response body, or null. */
export function parseLinkedPoRefusal(raw: string | null | undefined): LinkedPoRefusal | null {
  const j = parseJson(raw);
  if (!j || j.error !== 'linked_po_lines_affected' || !Array.isArray(j.lines)) return null;
  return { error: 'linked_po_lines_affected', mismatch: j.mismatch === true, message: String(j.message ?? ''), lines: j.lines as LinkedPoLine[] };
}

export const LINKED_SO_MISMATCH_WARNING =
  'If you keep the Sales Order as is, the goods received on this purchase order will not match the Sales Order line.';

export const LINKED_SO_SAVE_STOPPED =
  'Save stopped at a line linked to a Sales Order. Changes saved before it are kept; that line and the lines after it were not saved.';

/** "Also update" is offered only when every differing SO line can change. */
export const linkedSoCanUpdate = (lines: LinkedSoLine[]): boolean => lines.length > 0 && lines.every((l) => l.canUpdate);

const lineName = (l: { itemCode: string; description: string | null }): string =>
  [l.itemCode, l.description && l.description !== l.itemCode ? l.description : null].filter(Boolean).join(' - ');

/** The SO amendment confirm: which PO lines follow, which will not match. */
export function linkedPoConfirmText(r: LinkedPoRefusal): { title: string; body: string; confirmLabel: string; danger: boolean } {
  const notMatching = r.lines.filter((l) => !l.willFollow);
  const following = r.lines.filter((l) => l.willFollow);
  const parts: string[] = [];
  if (notMatching.length > 0) {
    parts.push(
      'These goods are the OLD specification and will not match the changed Sales Order line:\n'
      + notMatching.map((l) => {
        const where = l.receivedQty > 0
          ? `received ${l.receivedQty} on ${l.poNumber}${l.grnNumbers.length ? ` (GRN ${l.grnNumbers.join(', ')})` : ''}`
          : `allocated from ${l.poNumber}, which will not be changed`;
        return `- ${lineName(l)}: ${where}`;
      }).join('\n'),
    );
  }
  if (following.length > 0) {
    parts.push(
      'These purchase order lines will also be changed to the new specification:\n'
      + following.map((l) => `- ${lineName(l)}: ${l.poNumber}`).join('\n'),
    );
  }
  return r.mismatch
    ? { title: 'Received goods will not match', body: parts.join('\n\n'), confirmLabel: 'Save anyway', danger: true }
    : { title: 'Purchase order will also change', body: parts.join('\n\n'), confirmLabel: 'Save', danger: false };
}
