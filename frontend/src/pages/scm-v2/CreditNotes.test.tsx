/* The Credit & Debit Notes pages (docs/bugs/0827): the list with kind and
   status filters; New note raises a draft with the customer's sales order or
   name (a supplier for an SCN, an other debtor for an OCN) and lines whose
   account may stay blank (an OCN's may not); a note opens to its lines and
   posts or cancels; Print in the detail prints the one note and ticked rows
   print as one document in list order (docs/bugs/0834). Two pages since
   2026-10-28: Money in's customer & other-debtor notes, Money out's supplier
   notes. The server half is backend/tests/creditNotes.test.ts and
   otherDebtorCreditNote.test.ts. */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ConfirmProvider } from '../../vendor/scm/components/ConfirmDialog';
import { describe, expect, test, vi } from 'vitest';
import type { CreditNote } from '../../vendor/scm/lib/credit-note-queries';

const NOTES: CreditNote[] = [
  {
    id: 'n1', note_number: '2990-CN-2609-001', kind: 'CN', party_type: 'CUSTOMER', party_code: 'C-1', party_name: 'Larding Chen',
    supplier_id: null, so_doc_no: '2990-SO-2607-019', sales_invoice_id: null, ap_invoice_id: null, purchase_invoice_id: null, source_doc_no: 'DR-2609-001',
    note_date: '2026-09-01', total_sen: 15000, reason: 'Scratched leg', notes: null, status: 'DRAFT', je_no: null,
    created_at: '2026-09-01T00:00:00Z', created_by: 'Chew', posted_at: null, cancelled_at: null,
  },
  {
    id: 'n2', note_number: '2990-SCN-2609-001', kind: 'SCN', party_type: 'SUPPLIER', party_code: '405-H001', party_name: 'HOUZS VENTURE HOLDING SDN BHD',
    supplier_id: 'sup-h', so_doc_no: null, sales_invoice_id: null, ap_invoice_id: null, purchase_invoice_id: null, source_doc_no: 'PRT-2609-003',
    note_date: '2026-09-03', total_sen: 50000, reason: null, notes: null, status: 'POSTED', je_no: '2990-JE-2609-0007',
    created_at: '2026-09-03T00:00:00Z', created_by: 'Chew', posted_at: '2026-09-03T00:00:00Z', cancelled_at: null,
  },
  {
    id: 'n4', note_number: 'HC-OCN-2609-001', kind: 'OCN', party_type: 'ODEBTOR', party_code: null, party_name: 'EASTERN DECORATOR SDN. BHD.', debtor_code: '305-E003',
    supplier_id: null, debtor_id: 'deb-e', so_doc_no: null, sales_invoice_id: null, ap_invoice_id: null, purchase_invoice_id: null, source_doc_no: 'CN-2609-025',
    note_date: '2026-09-02', total_sen: 200_000, reason: 'Discount for exhibition rental — HOMES LIVING 9-12 JUL KLCC', notes: null, status: 'POSTED', je_no: 'HC-JE-2609-0101',
    created_at: '2026-10-29T00:00:00Z', created_by: 'Chew', posted_at: '2026-10-29T00:00:00Z', cancelled_at: null,
  },
  {
    id: 'n5', note_number: 'HC-SCN-2601-010', kind: 'SCN', party_type: 'SUPPLIER', party_code: '400-H003', party_name: 'HOOKKA MANUFACTURING SDN. BHD.',
    supplier_id: 'sup-h', so_doc_no: null, sales_invoice_id: null, ap_invoice_id: null, purchase_invoice_id: null, source_doc_no: null,
    note_date: '2026-01-30', total_sen: 2_000_000, reason: 'Opening 31/08 from AutoCount: AutoCount payment not knocked off HPV-2601-188', notes: null, status: 'POSTED', je_no: 'HC-JE-2608-0900',
    created_at: '2026-10-28T00:00:00Z', created_by: 'Opening import (AutoCount 31/08)', posted_at: '2026-10-28T00:00:00Z', cancelled_at: null, opening: true,
  },
];
const createMutate = vi.fn(async (body: unknown) => ({ ok: true, note: { ...NOTES[0]!, id: 'n3', note_number: '2990-CN-2609-002', ...(body as object) } }));
const postMutate = vi.fn(async (_id?: string) => ({ ok: true, jeNo: '2990-JE-2609-0008', status: 'posted' }));
const updateMutate = vi.fn(async (_body: unknown): Promise<{ ok: boolean; reposted?: boolean; jeNo?: string }> => ({ ok: true }));
const cancelMutate = vi.fn(async () => ({ ok: true }));
const notifySpy = vi.fn();
/* Scan supplier CN (owner 2026-10-01): the reader's answer for Diglant's display-discount note. */
const SCAN = {
  ok: true,
  read: { isCreditNote: true, vendorName: 'DIGLANT MANUFACTURING SDN. BHD.', vendorRegNo: '1459872-U', cnNumber: 'DGPSC26000263', cnDate: '2026-09-07', invoiceNumbers: ['DGSIZ26001811'], subtotalSen: 59_091, sstSen: 5_909, totalSen: 65_000, remark: '25% display discount' },
  supplier: { id: 'sup-d', code: '400-D002', name: 'DIGLANT MANUFACTURING SDN BHD.', confidence: 'exact' },
  lines: [
    { description: 'Mattress Akemi Medi+Health Equinox K — Aeon Big Puchong · inv. DGSIZ26001811', itemCode: 'T1MAMJA0MK', qty: 1, printedSen: 29_545, amountSen: 32_499, accountCode: '610-0001', accountName: 'DISCOUNT RECEIVED', rule: 'discount received', creditsDocId: 'pi-17' },
    { description: 'Mattress Akemi Medi+Health Equinox K — Mid Valley · inv. DGSIZ26001811', itemCode: 'T1MAMJA0MK', qty: 1, printedSen: 29_546, amountSen: 32_501, accountCode: '610-0001', accountName: 'DISCOUNT RECEIVED', rule: 'discount received', creditsDocId: 'pi-17' },
  ],
  invoices: [
    { kind: 'PI', id: 'pi-17', number: 'HC-PI-2610-017', invoiceRef: 'DGSIZ26001811', invoiceDate: '2026-09-07', totalSen: 260_000, paidSen: 0, status: 'POSTED', outstandingSen: 260_000 },
    { kind: 'PI', id: 'pi-18', number: 'HC-PI-2610-018', invoiceRef: 'DGSIZ26001811', invoiceDate: '2026-09-07', totalSen: 130_000, paidSen: 0, status: 'POSTED', outstandingSen: 130_000 },
  ],
  suggested: { kind: 'PI', id: 'pi-17', number: 'HC-PI-2610-017' },
  duplicates: [],
  notes: ['SST RM 59.09 is spread over the lines — the purchase was booked with its SST.'],
};
const scanMutate = vi.fn(async (_pages: unknown) => SCAN);
const ALLOCS = [{ id: 'al-1', kind: 'PI', docId: 'pi-1', number: '2990-PI-2609-004', amountSen: 20_000, appliedSen: 20_000, createdAt: '2026-09-03T00:00:00Z', createdBy: 'Chew' }];
const KO_ROWS = [
  { kind: 'PI', id: 'pi-1', number: '2990-PI-2609-004', invoiceRef: 'INV-70', invoiceDate: '2026-09-02', totalSen: 20_000, owedSen: 20_000, noteSen: 20_000, status: 'PAID' },
  { kind: 'PI', id: 'pi-2', number: '2990-PI-2609-007', invoiceRef: 'INV-77', invoiceDate: '2026-09-05', totalSen: 40_000, owedSen: 40_000, noteSen: 0, status: 'POSTED' },
];
const SUP_ROWS = [
  { kind: 'PI', id: 'pi-17', number: 'HC-PI-2610-017', invoiceRef: 'DGSIZ26001811', invoiceDate: '2026-09-07', totalSen: 260_000, owedSen: 260_000, noteSen: 0, status: 'POSTED' },
  { kind: 'PI', id: 'pi-18', number: 'HC-PI-2610-018', invoiceRef: 'DGSIZ26001811', invoiceDate: '2026-09-07', totalSen: 130_000, owedSen: 130_000, noteSen: 0, status: 'POSTED' },
];
const ODB_ROWS = [
  { kind: 'ODB', id: 'odb-5', number: 'HC-ODB-2608-005', invoiceRef: null, invoiceDate: '2026-08-05', totalSen: 6_920_000, owedSen: 6_920_000, noteSen: 0, status: 'POSTED' },
];
const setMutate = vi.fn();
const uploadMutate = vi.fn(async (_b: unknown) => ({ ok: true }));
const lastList = { value: '' };
const pdfSingle = vi.fn(async (..._args: unknown[]) => {});
const pdfBatch = vi.fn(async (..._args: unknown[]) => {});
const LINES = [{ id: 'l1', line_no: 1, description: 'Scratched leg — goodwill', account_code: '510-0000', amount_sen: 15000 }];

vi.mock('../../vendor/scm/lib/credit-note-pdf', () => ({ generateCreditNotePdf: pdfSingle, generateCreditNotesPdf: pdfBatch, knockedOffOf: () => null }));
vi.mock('../../vendor/scm/lib/authed-fetch', async (importOriginal) => ({
  ...(await importOriginal() as object),
  authedFetch: vi.fn(async (path: string) => {
    if (path === '/accounting/accounts') return { accounts: [{ account_code: '510-0000', account_name: 'RETURN INWARDS' }] };
    const m = /^\/credit-notes\/([^/]+)$/.exec(path);
    if (m) return { note: NOTES.find((n) => n.id === m[1])!, lines: LINES };
    throw new Error(`unexpected ${path}`);
  }),
}));

vi.mock('../../vendor/scm/lib/credit-note-queries', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useCreditNotes: (side: string, kind: string, status: string, opening: string) => { lastList.value = `${side}|${kind}|${status}|${opening}`; return { data: { rows: NOTES }, isLoading: false, isError: false, error: null }; },
  useCreditNoteDetail: (id: string | null) => ({
    data: id ? { note: NOTES.find((n) => n.id === id)!, lines: LINES, ...(id === 'n2' ? { allocations: ALLOCS, appliedSen: 20_000, leftSen: 30_000 } : {}) } : undefined,
    isLoading: false,
  }),
  useCreditNoteKnockOff: (id: string | null) => ({
    data: id === 'n2' ? { rows: KO_ROWS, totalSen: 50_000, takenSen: 20_000, leftSen: 30_000, posted: true }
      : id === 'n4' ? { rows: [{ ...ODB_ROWS[0]!, noteSen: 200_000 }], totalSen: 200_000, takenSen: 200_000, leftSen: 0, posted: true }
        : undefined,
    isLoading: false, isError: false, error: null,
  }),
  usePartyKnockOff: (party: { who: string; id: string } | null) => ({
    data: party?.who === 'supplier' && party.id === 'sup-d' ? { rows: SUP_ROWS }
      : party?.who === 'debtor' && party.id === 'deb-e' ? { rows: ODB_ROWS }
        : party ? { rows: [] } : undefined,
    isLoading: false, isError: false, error: null,
  }),
  useSetCreditNoteAllocations: () => ({ mutate: setMutate, isPending: false, isError: false, error: null, data: undefined }),
  useCreateCreditNote: () => ({ mutateAsync: createMutate, isPending: false, isError: false, error: null }),
  useUpdateCreditNote: () => ({ mutateAsync: updateMutate, isPending: false, isError: false, error: null }),
  usePostCreditNote: () => ({ mutate: postMutate, mutateAsync: postMutate, isPending: false, isError: false, isSuccess: false, error: null }),
  useCancelCreditNote: () => ({ mutate: cancelMutate, isPending: false, isError: false, error: null }),
  useScanSupplierCreditNote: () => ({ mutateAsync: scanMutate, isPending: false }),
  useCreditNoteFiles: () => ({ data: { files: [] }, isLoading: false }),
  useUploadCreditNoteFile: () => ({ mutateAsync: uploadMutate, isPending: false }),
  useDeleteCreditNoteFile: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('../../vendor/scm/components/NotifyDialog', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useNotify: () => notifySpy,
}));
vi.mock('../../vendor/scm/lib/payment-voucher-queries', async (importOriginal) => ({
  ...(await importOriginal() as object),
  fileToBase64: async (f: File) => `b64:${f.name}`,
}));
vi.mock('../../vendor/scm/lib/accounting-queries', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useAccountRoles: () => ({ data: { roles: { SALES_RETURNS: '510-0000', PURCHASE_RETURNS: '612-0000' }, overridden: {} } }),
  useAccounts: () => ({ data: { accounts: [
    { account_code: '510-0000', account_name: 'RETURN INWARDS', account_type: 'INCOME', parent_code: null, is_active: true },
    { account_code: '520-0000', account_name: 'DISCOUNT ALLOWED', account_type: 'INCOME', parent_code: null, is_active: true },
  ] }, isLoading: false }),
  useOtherDebtors: () => ({ data: { debtors: [
    { id: 'deb-e', name: 'EASTERN DECORATOR SDN. BHD.', code: '305-E003', phone: null, notes: null, is_active: true, outstanding_sen: 6_920_000 },
    { id: 'deb-x', name: 'CLOSED TENANT SDN BHD', phone: null, notes: null, is_active: false, outstanding_sen: 0 },
  ] }, isLoading: false }),
}));
vi.mock('../../vendor/scm/lib/suppliers-queries', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useSuppliers: () => ({ data: [{ id: 'sup-h', code: '405-H001', name: 'HOUZS VENTURE HOLDING SDN BHD' }, { id: 'sup-d', code: '400-D002', name: 'DIGLANT MANUFACTURING SDN BHD.' }], isLoading: false }),
}));

/* The event picker and labels (owner 2026-10-22: an event per supplier-note line). */
vi.mock('../../vendor/scm/lib/event-queries', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useEventLabels: () => ({ data: new Map([[2259, { id: 2259, name: 'JOHOR [AKEMI] INHOME @ SUTERA MALL', startDate: '2026-10-09', endDate: '2026-10-11' }]]), isLoading: false }),
  useEventOptions: () => ({ data: [{ id: 2259, name: 'JOHOR [AKEMI] INHOME @ SUTERA MALL', startDate: '2026-10-09', endDate: '2026-10-11' }], isLoading: false }),
}));

vi.mock('./ApInvoices', () => ({ ApInvoices: ({ docKind }: { docKind?: string }) => <div>AP invoices page · {docKind}</div> }));
vi.mock('./ArInvoices', () => ({ ArInvoices: ({ docKind }: { docKind?: string }) => <div>AR invoices page · {docKind}</div> }));

const { CreditNotes, bodyOf } = await import('./CreditNotes');

describe('the Credit & Debit Notes page', () => {
  test('lists the notes with their kind, party, reference, total and journal; the filters reach the query', () => {
    render(<MemoryRouter><ConfirmProvider><CreditNotes /></ConfirmProvider></MemoryRouter>);
    expect(screen.getByText('2990-CN-2609-001')).toBeTruthy();
    expect(screen.getByText('2990-SCN-2609-001')).toBeTruthy();
    expect(screen.getByText('Larding Chen')).toBeTruthy();
    expect(screen.getByText('2990-SO-2607-019 · DR-2609-001')).toBeTruthy();
    expect(screen.getByText('2990-JE-2609-0007')).toBeTruthy();
    expect(lastList.value).toBe('AR|ALL|ALL|all');
    fireEvent.click(screen.getByRole('tab', { name: 'Other debtor CN' }));
    expect(lastList.value).toBe('AR|OCN|ALL|all');
    fireEvent.change(screen.getByLabelText('Note status'), { target: { value: 'POSTED' } });
    expect(lastList.value).toBe('AR|OCN|POSTED|all');
  });

  /* Owner 2026-10-28: supplier & other creditor CN / DN 和 customer & other debtor CN / DN 分出来. */
  test('two pages: Money in asks for the customer and other-debtor notes, Money out for the supplier notes with the scan', () => {
    const { unmount } = render(<MemoryRouter><ConfirmProvider><CreditNotes /></ConfirmProvider></MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Credit / debit notes' })).toBeTruthy();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Credit & debit notes', 'Other debtor DN', 'All', 'CN', 'DN', 'Other debtor CN']);
    expect(screen.queryByLabelText('Supplier credit note pages')).toBeNull();
    unmount();
    render(<MemoryRouter><ConfirmProvider><CreditNotes side="AP" /></ConfirmProvider></MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Supplier & other creditor CN / DN' })).toBeTruthy();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Credit notes', 'Debit notes', 'Opening 31/08']);
    expect(lastList.value).toBe('AP|ALL|ALL|exclude');
    expect(screen.getByLabelText('Supplier credit note pages')).toBeTruthy();
  });

  /* Owner 2026-10-29: 期初那 85 张放在 "Opening 31/08" 分页 — AutoCount's payments not knocked off. */
  test('Money out\'s Opening 31/08 tab lists the opening credits alone; one opens with no Cancel and says where it changes', async () => {
    render(<MemoryRouter><ConfirmProvider><CreditNotes side="AP" /></ConfirmProvider></MemoryRouter>);
    fireEvent.click(screen.getByRole('tab', { name: 'Opening 31/08' }));
    expect(lastList.value).toBe('AP|ALL|ALL|only');
    expect(screen.getByText(/supplier payments not knocked off at 31\/08/)).toBeTruthy();
    fireEvent.click(screen.getByText('HC-SCN-2601-010'));
    const dialog = await screen.findByLabelText('Credit or debit note');
    expect(within(dialog).getByLabelText('Opening balance').textContent).toContain('changed on Finance › Opening Balance');
    expect(within(dialog).queryByText('Cancel note')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Credit notes' }));
    expect(lastList.value).toBe('AP|ALL|ALL|exclude');
  });

  test('an opening note has no Edit', async () => {
    render(<MemoryRouter><ConfirmProvider><CreditNotes side="AP" /></ConfirmProvider></MemoryRouter>);
    fireEvent.click(screen.getByText('HC-SCN-2601-010'));
    const dialog = await screen.findByLabelText('Credit or debit note');
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  test('a note opens to its lines, and a draft posts', async () => {
    render(<MemoryRouter><ConfirmProvider><CreditNotes /></ConfirmProvider></MemoryRouter>);
    fireEvent.click(screen.getByText('2990-CN-2609-001'));
    const dialog = await screen.findByLabelText('Credit or debit note');
    expect(within(dialog).getByText('Scratched leg — goodwill')).toBeTruthy();
    expect(within(dialog).getByText('510-0000')).toBeTruthy();
    fireEvent.click(within(dialog).getByText('Post to ledger'));
    expect(postMutate).toHaveBeenCalledWith('n1');
  });

  test('New note raises a draft: the sales order names the customer, a blank account is left to the default', async () => {
    render(<MemoryRouter><ConfirmProvider><CreditNotes /></ConfirmProvider></MemoryRouter>);
    fireEvent.click(screen.getByText('New note'));
    const dialog = await screen.findByLabelText('Note form');
    expect(within(dialog).getByPlaceholderText('— Default · 510-0000 RETURN INWARDS —')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Sales order'), { target: { value: '2990-SO-2607-019' } });
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Scratched leg' } });
    fireEvent.change(within(dialog).getByLabelText('Line 1 description'), { target: { value: 'Goodwill' } });
    fireEvent.change(within(dialog).getByLabelText('Line 1 amount'), { target: { value: '150' } });
    fireEvent.click(within(dialog).getByText('Save as draft'));
    await waitFor(() => expect(createMutate).toHaveBeenCalled());
    expect(createMutate.mock.calls[0]?.[0]).toEqual({
      kind: 'CN', noteDate: expect.any(String), reason: 'Scratched leg', sourceDocNo: null, soDocNo: '2990-SO-2607-019',
      lines: [{ description: 'Goodwill', accountCode: null, amountSen: 15000 }],
      allocations: [],
      idempotencyKey: expect.any(String),
    });
  });

  test('an amount typed with thousands separators is read, never sent as null (G1 #5531 class)', async () => {
    const body = bodyOf({ kind: 'SCN', noteDate: '2026-11-10', soDocNo: '', partyName: '', supplierId: 'sup-h', sourceDocNo: '', reason: '', lines: [
      { rid: 1, description: '', accountCode: '', amountRm: '3,500.00', projectId: null },
      { rid: 2, description: '', accountCode: '', amountRm: '  ', projectId: null },
    ] });
    expect(body.lines).toEqual([{ description: null, accountCode: null, amountSen: 350000 }]);
    const bad = { kind: 'SCN' as const, noteDate: '2026-11-10', soDocNo: '', partyName: '', supplierId: 'sup-h', sourceDocNo: '', reason: '', lines: [{ rid: 1, description: '', accountCode: '', amountRm: '3.500,00', projectId: null }] };
    expect(() => bodyOf(bad)).toThrow(/Line 1/);

    createMutate.mockClear();
    render(<MemoryRouter><ConfirmProvider><CreditNotes /></ConfirmProvider></MemoryRouter>);
    fireEvent.click(screen.getByText('New note'));
    const dialog = await screen.findByLabelText('Note form');
    fireEvent.change(within(dialog).getByLabelText('Sales order'), { target: { value: '2990-SO-2607-019' } });
    fireEvent.change(within(dialog).getByLabelText('Line 1 amount'), { target: { value: 'abc' } });
    expect(within(dialog).getByRole('alert').textContent).toMatch(/Line 1/);
    expect((within(dialog).getByText('Save as draft').closest('button') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Line 1 amount'), { target: { value: '3,500.00' } });
    expect(within(dialog).queryByRole('alert')).toBeNull();
    fireEvent.click(within(dialog).getByText('Save as draft'));
    await waitFor(() => expect(createMutate).toHaveBeenCalled());
    expect((createMutate.mock.calls[0]?.[0] as { lines: unknown }).lines).toEqual([{ description: null, accountCode: null, amountSen: 350000 }]);
  });

  test('the body of a supplier note carries the supplier, and a typed customer name stands in for an order', () => {
    const scn = bodyOf({ kind: 'SCN', noteDate: '2026-09-03', soDocNo: '', partyName: '', supplierId: 'sup-h', sourceDocNo: 'PRT-2609-003', reason: '', lines: [{ rid: 1, description: '', accountCode: '', amountRm: '500', projectId: null }] });
    expect(scn).toEqual({ kind: 'SCN', noteDate: '2026-09-03', reason: null, sourceDocNo: 'PRT-2609-003', supplierId: 'sup-h', allocations: [], lines: [{ description: null, accountCode: null, amountSen: 50000 }] });
    const typed = bodyOf({ kind: 'DN', noteDate: '2026-09-03', soDocNo: '', partyName: 'Walk-in Ah Meng', supplierId: '', sourceDocNo: '', reason: 'Late fee', lines: [{ rid: 1, description: 'Late fee', accountCode: '520-0000', amountRm: '20.50', projectId: null }] });
    expect(typed).toMatchObject({ kind: 'DN', partyName: 'Walk-in Ah Meng', lines: [{ description: 'Late fee', accountCode: '520-0000', amountSen: 2050 }] });
    const ocn = bodyOf({ kind: 'OCN', noteDate: '2026-09-02', soDocNo: '', partyName: '', supplierId: '', debtorId: 'deb-e', sourceDocNo: 'CN-2609-025', reason: '', lines: [{ rid: 1, description: '', accountCode: '520-0000', amountRm: '2000', projectId: null }] });
    expect(ocn).toEqual({ kind: 'OCN', noteDate: '2026-09-02', reason: null, sourceDocNo: 'CN-2609-025', debtorId: 'deb-e', allocations: [], lines: [{ description: null, accountCode: '520-0000', amountSen: 200000 }] });
  });

  test('a supplier note line carries the event it is for; a line with none sends none (owner 2026-10-22)', () => {
    const scn = bodyOf({ kind: 'SCN', noteDate: '2026-10-20', soDocNo: '', partyName: '', supplierId: 'sup-h', sourceDocNo: '', reason: 'Rental refund', lines: [
      { rid: 1, description: 'Rental credit', accountCode: '900-R032', amountRm: '2000', projectId: 2259 },
      { rid: 2, description: 'Other', accountCode: '', amountRm: '10', projectId: null },
    ] });
    expect(scn.lines).toEqual([
      { description: 'Rental credit', accountCode: '900-R032', amountSen: 200000, projectId: 2259 },
      { description: 'Other', accountCode: null, amountSen: 1000 },
    ]);
  });

  test('Print in the detail prints the one note with its lines and the chart\'s names; ticked rows print as ONE document in list order (docs/bugs/0834)', async () => {
    render(<MemoryRouter><ConfirmProvider><CreditNotes /></ConfirmProvider></MemoryRouter>);
    fireEvent.click(screen.getByText('2990-CN-2609-001'));
    const dialog = await screen.findByLabelText('Credit or debit note');
    fireEvent.click(within(dialog).getByText('Print'));
    await waitFor(() => expect(pdfSingle).toHaveBeenCalled());
    expect(pdfSingle.mock.calls[0]?.[0]).toMatchObject({ note_number: '2990-CN-2609-001' });
    expect(pdfSingle.mock.calls[0]?.[1]).toEqual([expect.objectContaining({ account_code: '510-0000', amount_sen: 15000 })]);
    expect((pdfSingle.mock.calls[0]?.[2] as (code: string) => string | null)('510-0000')).toBe('RETURN INWARDS');
    expect(pdfSingle.mock.calls[0]?.[3]).toEqual({ action: 'print', knockedOff: null });

    fireEvent.click(screen.getByLabelText('Tick 2990-SCN-2609-001'));
    fireEvent.click(screen.getByLabelText('Tick 2990-CN-2609-001'));
    expect(screen.getByText('2 ticked')).toBeTruthy();
    fireEvent.click(screen.getByText('Print 2'));
    await waitFor(() => expect(pdfBatch).toHaveBeenCalled());
    const items = pdfBatch.mock.calls[0]?.[0] as Array<{ header: { note_number: string }; lines: unknown[] }>;
    expect(items.map((i) => i.header.note_number)).toEqual(['2990-CN-2609-001', '2990-SCN-2609-001']);
    expect(items[0]?.lines).toHaveLength(1);
    expect(pdfBatch.mock.calls[0]?.[2]).toEqual({ action: 'print' });
  });
});

/* Scan supplier CN (owner 2026-10-01: supplier 给我 cn，我要做 ocr for cn；这个 cn 可能会 link 去相对应的 supplier invoice). */
describe('Scan supplier CN', () => {
  test('the paper fills the New note form — supplier, CN number, date, reason, lines on their accounts, the invoice it names ticked; Save sends them and the pages attach', async () => {
    createMutate.mockClear(); scanMutate.mockClear(); uploadMutate.mockClear();
    render(<MemoryRouter><ConfirmProvider><CreditNotes side="AP" /></ConfirmProvider></MemoryRouter>);
    const page = new File(['%PDF'], 'DGPSC26000263.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('Supplier credit note pages'), { target: { files: [page] } });
    await waitFor(() => expect(scanMutate).toHaveBeenCalledWith([{ name: 'DGPSC26000263.pdf', mime: 'application/pdf', dataBase64: 'b64:DGPSC26000263.pdf' }]));
    const d = await screen.findByLabelText('What the credit note reads');
    expect(within(d).getByText('SST RM 59.09 is spread over the lines — the purchase was booked with its SST.')).toBeTruthy();
    expect(within(d).getByLabelText('The invoice the paper names').textContent).toContain('HC-PI-2610-017 is ticked under Knock off below');
    const ko = screen.getByLabelText("Knock off the supplier's invoices");
    expect((within(ko).getByLabelText('Knock off HC-PI-2610-017') as HTMLInputElement).checked).toBe(true);
    expect((within(ko).getByLabelText('Amount off HC-PI-2610-017') as HTMLInputElement).value).toBe('650.00');
    expect((within(ko).getByLabelText('Knock off HC-PI-2610-018') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Line 1 amount') as HTMLInputElement).value).toBe('324.99');
    expect((screen.getByLabelText('Reference') as HTMLInputElement).value).toBe('DGPSC26000263');
    fireEvent.click(screen.getByText('Save as draft'));
    await waitFor(() => expect(createMutate).toHaveBeenCalledTimes(1));
    expect(createMutate.mock.calls[0]![0]).toMatchObject({
      kind: 'SCN', supplierId: 'sup-d', noteDate: '2026-09-07', sourceDocNo: 'DGPSC26000263', reason: '25% display discount', purchaseInvoiceId: 'pi-17',
      allocations: [{ kind: 'PI', id: 'pi-17', amountSen: 65_000 }],
      lines: [{ accountCode: '610-0001', amountSen: 32_499 }, { accountCode: '610-0001', amountSen: 32_501 }],
    });
    await waitFor(() => expect(uploadMutate).toHaveBeenCalledWith({ noteId: 'n3', file: { name: 'DGPSC26000263.pdf', mime: 'application/pdf', dataBase64: 'b64:DGPSC26000263.pdf' } }));
  });

  test('Save & post whose post fails leaves a draft; Save & post again updates and posts that draft, no second create or upload', async () => {
    createMutate.mockClear(); uploadMutate.mockClear(); updateMutate.mockClear(); postMutate.mockClear();
    postMutate.mockImplementationOnce(async () => { throw new Error('ledger busy'); });
    render(<MemoryRouter><ConfirmProvider><CreditNotes side="AP" /></ConfirmProvider></MemoryRouter>);
    const page = new File(['%PDF'], 'DGPSC26000263.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('Supplier credit note pages'), { target: { files: [page] } });
    await screen.findByLabelText('What the credit note reads');
    fireEvent.click(screen.getByText('Save & post'));
    await waitFor(() => expect(postMutate).toHaveBeenCalledTimes(1));
    expect(createMutate).toHaveBeenCalledTimes(1);
    expect(uploadMutate).toHaveBeenCalledTimes(1);
    expect(screen.getByText('The note is saved as a draft. Saving again updates that draft - no second note is made.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Display discount, corrected' } });
    fireEvent.click(screen.getByText('Save & post'));
    await waitFor(() => expect(postMutate).toHaveBeenCalledTimes(2));
    expect(createMutate).toHaveBeenCalledTimes(1);
    expect(uploadMutate).toHaveBeenCalledTimes(1);
    expect(updateMutate).toHaveBeenCalledWith(expect.objectContaining({ id: 'n3', reason: 'Display discount, corrected' }));
    expect(postMutate).toHaveBeenLastCalledWith('n3');
  });

  test('unticking the named invoice keeps the credit with the supplier — the invoice on the paper stays its reference', async () => {
    createMutate.mockClear();
    render(<MemoryRouter><ConfirmProvider><CreditNotes side="AP" /></ConfirmProvider></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Supplier credit note pages'), { target: { files: [new File(['%PDF'], 'cn.pdf', { type: 'application/pdf' })] } });
    await screen.findByLabelText('What the credit note reads');
    const ko = screen.getByLabelText("Knock off the supplier's invoices");
    fireEvent.click(within(ko).getByLabelText('Knock off HC-PI-2610-017'));
    expect(screen.getByLabelText('Knock-off total').textContent).toContain('credit left RM 650.00 of RM 650.00');
    fireEvent.click(screen.getByText('Save as draft'));
    await waitFor(() => expect(createMutate).toHaveBeenCalledTimes(1));
    expect(createMutate.mock.calls[0]![0]).toMatchObject({ purchaseInvoiceId: 'pi-17', allocations: [] });
  });

  test("another of the supplier's invoices can be ticked instead", async () => {
    createMutate.mockClear();
    render(<MemoryRouter><ConfirmProvider><CreditNotes side="AP" /></ConfirmProvider></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Supplier credit note pages'), { target: { files: [new File(['%PDF'], 'cn.pdf', { type: 'application/pdf' })] } });
    await screen.findByLabelText('What the credit note reads');
    const ko = screen.getByLabelText("Knock off the supplier's invoices");
    fireEvent.click(within(ko).getByLabelText('Knock off HC-PI-2610-017'));
    fireEvent.click(within(ko).getByLabelText('Knock off HC-PI-2610-018'));
    fireEvent.click(screen.getByText('Save as draft'));
    await waitFor(() => expect(createMutate).toHaveBeenCalledTimes(1));
    expect(createMutate.mock.calls[0]![0]).toMatchObject({ allocations: [{ kind: 'PI', id: 'pi-18', amountSen: 65_000 }] });
  });
});

/* Knock off like an AP Payment (owner 2026-10-02: CN 的方式应该是类似 ap payment 这样 knock off；
   扣错了就我 untick 会 knock off 的 invoice 就行了). */
describe('a posted supplier note\'s knock-off', () => {
  test('untick gives an invoice back, a tick takes another; Save knock-off carries it out', async () => {
    setMutate.mockClear();
    render(<MemoryRouter><ConfirmProvider><CreditNotes side="AP" /></ConfirmProvider></MemoryRouter>);
    fireEvent.click(screen.getByText('2990-SCN-2609-001'));
    const ko = await screen.findByLabelText("Knock off the supplier's invoices");
    expect((within(ko).getByLabelText('Knock off 2990-PI-2609-004') as HTMLInputElement).checked).toBe(true);
    expect((within(ko).getByLabelText('Knock off 2990-PI-2609-007') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByLabelText('Knock-off total').textContent).toContain('credit left RM 300.00 of RM 500.00');
    expect(screen.queryByText('Save knock-off')).toBeNull();

    fireEvent.click(within(ko).getByLabelText('Knock off 2990-PI-2609-004'));
    fireEvent.click(within(ko).getByLabelText('Knock off 2990-PI-2609-007'));
    expect((within(ko).getByLabelText('Amount off 2990-PI-2609-007') as HTMLInputElement).value).toBe('400.00');
    fireEvent.click(screen.getByText('Save knock-off'));
    expect(setMutate).toHaveBeenCalledWith({ noteId: 'n2', targets: [{ kind: 'PI', id: 'pi-2', amountSen: 40_000 }] }, expect.anything());
  });

  test('a typed figure takes part; more than the credit reaches is pulled back; Undo changes puts the ticks back', async () => {
    setMutate.mockClear();
    render(<MemoryRouter><ConfirmProvider><CreditNotes side="AP" /></ConfirmProvider></MemoryRouter>);
    fireEvent.click(screen.getByText('2990-SCN-2609-001'));
    const ko = await screen.findByLabelText("Knock off the supplier's invoices");
    const amount = within(ko).getByLabelText('Amount off 2990-PI-2609-007');
    fireEvent.focus(amount); fireEvent.change(amount, { target: { value: '450' } }); fireEvent.blur(amount);
    await waitFor(() => expect((within(ko).getByLabelText('Amount off 2990-PI-2609-007') as HTMLInputElement).value).toBe('300.00'));
    expect(screen.getByLabelText('Knock-off total').textContent).toContain('credit left RM 0.00 of RM 500.00');
    fireEvent.click(screen.getByText('Save knock-off'));
    expect(setMutate).toHaveBeenCalledWith({ noteId: 'n2', targets: [{ kind: 'PI', id: 'pi-1', amountSen: 20_000 }, { kind: 'PI', id: 'pi-2', amountSen: 30_000 }] }, expect.anything());
    fireEvent.click(screen.getByText('Undo changes'));
    expect((within(ko).getByLabelText('Knock off 2990-PI-2609-007') as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByText('Save knock-off')).toBeNull();
  });
});

/* An other debtor's credit note (owner 2026-10-28: Customer & Other Debtor CN / DN —「可以」):
   to one of the Other Debtors registry, every line on its own account, knocking off
   the debtor's bills on the same table a supplier note uses. */
describe("an other debtor's credit note", () => {
  test('New note: pick the debtor, name each line\'s account, tick the bill it comes off; Save sends them', async () => {
    createMutate.mockClear();
    render(<MemoryRouter><ConfirmProvider><CreditNotes /></ConfirmProvider></MemoryRouter>);
    fireEvent.click(screen.getByText('New note'));
    const dialog = await screen.findByLabelText('Note form');
    fireEvent.change(within(dialog).getByLabelText('Kind'), { target: { value: 'OCN' } });
    expect(within(dialog).getByText("Pick the other debtor to see their bills.")).toBeTruthy();
    fireEvent.focus(within(dialog).getByRole('combobox', { name: 'Other debtor' }));
    expect(screen.queryByRole('option', { name: 'CLOSED TENANT SDN BHD' })).toBeNull();
    fireEvent.mouseDown(screen.getByRole('option', { name: 'EASTERN DECORATOR SDN. BHD. · 305-E003' }));
    fireEvent.change(within(dialog).getByLabelText('Reference'), { target: { value: 'CN-2609-025' } });
    fireEvent.change(within(dialog).getByLabelText('Line 1 description'), { target: { value: 'Discount for exhibition rental' } });
    fireEvent.change(within(dialog).getByLabelText('Line 1 amount'), { target: { value: '2000' } });
    expect(within(dialog).getByText("Pick an account on every line — an other debtor's credit note has no default account.")).toBeTruthy();
    expect(within(dialog).getByText('Save as draft').closest('button')?.disabled).toBe(true);
    fireEvent.focus(within(dialog).getByPlaceholderText('— pick the account —'));
    fireEvent.mouseDown(screen.getByRole('option', { name: '520-0000 · DISCOUNT ALLOWED' }));
    const ko = within(dialog).getByLabelText("Knock off the debtor's bills");
    expect(within(ko).queryByText('Supplier Ref')).toBeNull();
    fireEvent.click(within(ko).getByLabelText('Knock off HC-ODB-2608-005'));
    expect((within(ko).getByLabelText('Amount off HC-ODB-2608-005') as HTMLInputElement).value).toBe('2,000.00');
    expect(within(dialog).getByLabelText('Knock-off total').textContent).toContain('credit left RM 0.00 of RM 2,000.00 — it stays with the debtor.');
    fireEvent.click(within(dialog).getByText('Save as draft'));
    await waitFor(() => expect(createMutate).toHaveBeenCalledTimes(1));
    expect(createMutate.mock.calls[0]![0]).toEqual({
      kind: 'OCN', noteDate: expect.any(String), reason: null, sourceDocNo: 'CN-2609-025', debtorId: 'deb-e',
      allocations: [{ kind: 'ODB', id: 'odb-5', amountSen: 200_000 }],
      lines: [{ description: 'Discount for exhibition rental', accountCode: '520-0000', amountSen: 200_000 }],
      idempotencyKey: expect.any(String),
    });
  });

  test('a posted one opens to the bill it knocked off — untick gives the bill back, like a receipt', async () => {
    setMutate.mockClear();
    render(<MemoryRouter><ConfirmProvider><CreditNotes /></ConfirmProvider></MemoryRouter>);
    fireEvent.click(screen.getByText('HC-OCN-2609-001'));
    const dialog = await screen.findByLabelText('Credit or debit note');
    expect(within(dialog).getByText('Other debtor credit note HC-OCN-2609-001')).toBeTruthy();
    expect(within(dialog).getByText('· 305-E003')).toBeTruthy();
    const ko = within(dialog).getByLabelText("Knock off the debtor's bills");
    expect((within(ko).getByLabelText('Knock off HC-ODB-2608-005') as HTMLInputElement).checked).toBe(true);
    expect(within(dialog).getByText('tick to knock a bill off, untick to give it back — like a receipt')).toBeTruthy();
    fireEvent.click(within(ko).getByLabelText('Knock off HC-ODB-2608-005'));
    expect(within(dialog).getByLabelText('Knock-off total').textContent).toContain('credit left RM 2,000.00 of RM 2,000.00 — it stays with the debtor.');
    fireEvent.click(within(dialog).getByText('Save knock-off'));
    expect(setMutate).toHaveBeenCalledWith({ noteId: 'n4', targets: [] }, expect.anything());
  });
});

/* The debit notes (owner 2026-10-28: 再加 supplier DN; Customer & Other Debtor CN / DN) are
   bills of their own kind: each page's tab shows the bills page narrowed to them. */
describe('the debit-note tabs', () => {
  test('Money out\'s Debit notes shows the AP invoices narrowed to supplier DNs; Money in\'s Other debtor DN the debtor bills narrowed to DNs', async () => {
    const { unmount } = render(<MemoryRouter><ConfirmProvider><CreditNotes side="AP" /></ConfirmProvider></MemoryRouter>);
    fireEvent.click(screen.getByRole('tab', { name: 'Debit notes' }));
    expect(await screen.findByText('AP invoices page · DN')).toBeTruthy();
    expect(screen.queryByText('New note')).toBeNull();
    expect(screen.queryByLabelText('Supplier credit note pages')).toBeNull();
    expect(screen.queryByLabelText('Note status')).toBeNull();
    unmount();
    render(<MemoryRouter><ConfirmProvider><CreditNotes /></ConfirmProvider></MemoryRouter>);
    fireEvent.click(screen.getByRole('tab', { name: 'Other debtor DN' }));
    expect(await screen.findByText('AR invoices page · DN')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'CN' })).toBeNull();
  });
});

const { NotePage } = await import('./NotePage');
describe('a note as its own page', () => {
  test('the supplier note page shows the note, says its credit is still to use, keeps its buttons and reads its trail', () => {
    render(
      <MemoryRouter initialEntries={['/scm/supplier-notes/n2']}>
        <ConfirmProvider><Routes><Route path="/scm/supplier-notes/:id" element={<NotePage side="AP" />} /></Routes></ConfirmProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText('Supplier credit note')).toBeTruthy();
    expect(screen.getByText('To use')).toBeTruthy();
    expect(screen.getByText('Print')).toBeTruthy();
    expect(screen.getByText('Cancel note')).toBeTruthy();
    expect(screen.getByText('Add task')).toBeTruthy();
    expect(screen.getByText('Knocked off 2990-PI-2609-004')).toBeTruthy();
  });

  /* Owner 2026-12-29: 「可以做了」 — a posted note is edited the way a posted bill is. */
  test('a posted note is edited on its page: its account changes, its knock-off is not on the form, and it says which entry books it', async () => {
    updateMutate.mockResolvedValueOnce({ ok: true, reposted: true, jeNo: '2990-JE-2609-0011' });
    render(
      <MemoryRouter initialEntries={['/scm/supplier-notes/n2']}>
        <ConfirmProvider><Routes><Route path="/scm/supplier-notes/:id" element={<NotePage side="AP" />} /></Routes></ConfirmProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByLabelText('Note form');
    expect(within(dialog).getByRole('note', { name: 'Already on the books' }).textContent)
      .toBe('This note is on the books — saving re-posts it: the old journal gets a contra, a fresh one books what you save. RM 200.00 of it is already knocked off, so the total cannot fall below that; what it knocks off is changed on the note itself.');
    expect(within(dialog).queryByText('Save & post')).toBeNull();
    expect(within(dialog).queryByText('2990-PI-2609-004')).toBeNull();
    const save = within(dialog).getByText('Save & re-post').closest('button') as HTMLButtonElement;
    fireEvent.change(within(dialog).getByLabelText('Line 1 amount'), { target: { value: '199.99' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Line 1 amount'), { target: { value: '200' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(notifySpy).toHaveBeenCalledWith({
      title: '2990-SCN-2609-001 saved', body: 'The note was re-posted — the old journal got its contra and 2990-JE-2609-0011 books it as saved.', tone: 'info',
    }));
    expect(updateMutate).toHaveBeenLastCalledWith({
      id: 'n2', noteDate: '2026-09-03', reason: null, sourceDocNo: 'PRT-2609-003', lines: [{ description: 'Scratched leg — goodwill', accountCode: '510-0000', amountSen: 20_000 }],
    });
    expect(screen.queryByLabelText('Note form')).toBeNull();
  });
});

describe('cancelling a note raised from a delivery return', () => {
  const ask = async (over: Partial<CreditNote>) => {
    const was = NOTES[0]!;
    NOTES[0] = { ...was, ...over };
    try {
      render(
        <MemoryRouter initialEntries={['/scm/credit-notes/n1']}>
          <ConfirmProvider><Routes><Route path="/scm/credit-notes/:id" element={<NotePage side="AR" />} /></Routes></ConfirmProvider>
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Cancel note' }));
      return (await screen.findByText('Cancel 2990-CN-2609-001?')).closest('[role="dialog"], [role="alertdialog"]')?.textContent ?? document.body.textContent;
    } finally { NOTES[0] = was; }
  };
  test('says the system raises no other by itself', async () => {
    expect(await ask({ delivery_return_id: 'dr-1' })).toContain('The draft stays on file as cancelled. The system does not raise it again by itself: create it from the delivery return if the goods are still to be credited.');
  });
  test('a note of no return asks as before', async () => {
    expect(await ask({ delivery_return_id: null })).not.toContain('raise it again by itself');
  });
});

describe('why a deposit note knocks nothing off', () => {
  test('an AutoCount deposit note says it brings the AutoCount deposit onto the customer, at its invoice', async () => {
    const { depositPaperLine } = await import('./CreditNoteKnockOff');
    expect(depositPaperLine({ kind: 'autocount', di: null }, { id: 'si-8', number: 'HC-SI-2611-008', date: '2026-11-02', totalSen: 200_000 }))
      .toBe("It brings the deposit paid in AutoCount onto the customer at invoice HC-SI-2611-008 — the order's deposit already lowers that invoice, so it knocks nothing off.");
    expect(depositPaperLine({ kind: 'autocount', di: null }, null))
      .toBe("It brings the deposit paid in AutoCount onto the customer — the order's deposit already lowers that invoice, so it knocks nothing off.");
    expect(depositPaperLine(null, null)).toBeNull();
  });
});
