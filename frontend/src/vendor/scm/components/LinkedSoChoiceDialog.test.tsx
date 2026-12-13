/* Owner 2026-12-03: a PO spec change asks about its linked SO line(s), warns
   the goods will not match if kept, and never offers "update" for a line that
   cannot change. Also pins the SO amendment confirm text. */

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { useState } from 'react';
import { useLinkedSoChoice } from './LinkedSoChoiceDialog';
import {
  LINKED_SO_MISMATCH_WARNING,
  linkedPoConfirmText,
  parseLinkedPoRefusal,
  parseLinkedSoAmendmentFailure,
  parseLinkedSoRefusal,
  raisedSoAmendmentsNotice,
  type LinkedSoLine,
} from '../lib/linked-docs-change';

const line = (over: Partial<LinkedSoLine> = {}): LinkedSoLine => ({
  soItemId: 'si-1', soDocNo: 'HC-SO-2612-001', itemCode: 'JAGER-3S', description: 'Jager 3 seater',
  link: 'direct', soSpec: 'EZ-010', poSpec: 'EZ-020', canUpdate: true, blockedReason: null, ...over,
});

const Asker = ({ lines }: { lines: LinkedSoLine[] }) => {
  const choice = useLinkedSoChoice();
  const [answer, setAnswer] = useState('unasked');
  return (
    <div>
      <button type="button" onClick={async () => setAnswer(String(await choice.ask(lines)))}>ask</button>
      <output>{answer}</output>
      {choice.dialog}
    </div>
  );
};

describe('LinkedSoChoiceDialog', () => {
  test('lists the SO line, both specs and the warning; each button answers', async () => {
    for (const [label, expected] of [['Raise an SO amendment for the SO line', 'amend'], ['Keep the SO as is', 'keep'], ['Cancel save', 'null']] as const) {
      const { unmount } = render(<Asker lines={[line()]} />);
      fireEvent.click(screen.getByText('ask'));
      expect(await screen.findByText('HC-SO-2612-001')).toBeTruthy();
      expect(screen.getByText(/EZ-010/)).toBeTruthy();
      expect(screen.getByText(/EZ-020/)).toBeTruthy();
      expect(screen.getByText(LINKED_SO_MISMATCH_WARNING)).toBeTruthy();
      fireEvent.click(screen.getByText(label));
      expect(await screen.findByText(expected)).toBeTruthy();
      unmount();
    }
  });

  test('a line that cannot change says why and "update" is not offered', async () => {
    render(<Asker lines={[line(), line({ soItemId: 'si-2', canUpdate: false, blockedReason: 'Already delivered.' })]} />);
    fireEvent.click(screen.getByText('ask'));
    expect(await screen.findByText(/Cannot amend: Already delivered\./)).toBeTruthy();
    expect(screen.queryByText(/Raise an SO amendment/)).toBeNull();
    expect(screen.getByText('Keep the SO as is')).toBeTruthy();
  });
});

describe('linked-docs-change parsing and text', () => {
  test('parses the PO line refusal and ignores other bodies', () => {
    const raw = JSON.stringify({ error: 'linked_so_variant_differs', message: 'm', lines: [line()] });
    expect(parseLinkedSoRefusal(raw)?.lines).toHaveLength(1);
    expect(parseLinkedSoRefusal('{"error":"so_line_frozen"}')).toBeNull();
    expect(parseLinkedSoRefusal(undefined)).toBeNull();
  });

  test('the amendment confirm names the GRN and asks "Save anyway" when goods will not match', () => {
    const r = parseLinkedPoRefusal(JSON.stringify({
      error: 'linked_po_lines_affected', mismatch: true, message: 'm',
      lines: [
        { soItemId: 'si-1', itemCode: 'JAGER-3S', description: null, poNumber: 'HC-PO-1', link: 'direct', receivedQty: 1, grnNumbers: ['HC-GRN-7'], willFollow: false },
        { soItemId: 'si-2', itemCode: 'BED-Q', description: null, poNumber: 'HC-PO-2', link: 'direct', receivedQty: 0, grnNumbers: [], willFollow: true },
      ],
    }));
    if (!r) throw new Error('not parsed');
    const t = linkedPoConfirmText(r);
    expect(t).toMatchObject({ title: 'Received goods will not match', confirmLabel: 'Save anyway', danger: true });
    expect(t.body).toContain('received 1 on HC-PO-1 (GRN HC-GRN-7)');
    expect(t.body).toContain('will not match');
    expect(t.body).toContain('BED-Q: HC-PO-2');
  });

  test('when every PO line follows, the confirm states which ones will change', () => {
    const t = linkedPoConfirmText({
      error: 'linked_po_lines_affected', mismatch: false, message: 'm',
      lines: [{ soItemId: 'si-2', itemCode: 'BED-Q', description: null, poNumber: 'HC-PO-2', link: 'direct', receivedQty: 0, grnNumbers: [], willFollow: true }],
    });
    expect(t).toMatchObject({ title: 'Purchase order amendment will follow', confirmLabel: 'Save', danger: false });
    expect(t.body).toContain('A follow-up purchase order amendment will be raised');
  });

  test('raised SO amendments are named with the approval they need', () => {
    expect(raisedSoAmendmentsNotice(undefined)).toBeNull();
    expect(raisedSoAmendmentsNotice([])).toBeNull();
    expect(raisedSoAmendmentsNotice([{ soDocNo: 'HC-SO-1', amendmentId: 'a', amendmentNo: 'HC-SOA-1' }]))
      .toBe('Sales Order amendment HC-SOA-1 (HC-SO-1) was raised. It needs approval before the Sales Order changes.');
    expect(raisedSoAmendmentsNotice([
      { soDocNo: 'HC-SO-1', amendmentId: 'a', amendmentNo: 'HC-SOA-1' },
      { soDocNo: 'HC-SO-2', amendmentId: 'b', amendmentNo: 'HC-SOA-2' },
    ])).toContain('were raised. They need approval');
  });

  test('a refused SO amendment reads back its reason', () => {
    expect(parseLinkedSoAmendmentFailure(JSON.stringify({ error: 'linked_so_amendment_failed', message: 'why' }))).toBe('why');
    expect(parseLinkedSoAmendmentFailure(JSON.stringify({ error: 'other', message: 'why' }))).toBeNull();
  });
});
