/* Product request (owner 2026-10-06; 2026-10-15 方案 A: header + lines) — the
   Product Requests page. Pinned:
     • a salesperson raises a request with SEVERAL lines — each an existing SKU
       or a new Model by name, fabric / size / leg, qty — plus the
       use, where and when, and it is sent with the fields the server reads;
     • a repack line is always an existing SKU; a new product line may name a
       new Model; a line can be added and removed;
     • the requester edits or withdraws their own waiting request; a rejected one
       shows the Purchaser's note and goes back with "Fix and send again";
     • the Purchaser approves the whole request, rejects with a note it must
       give, builds the Model + SKU PER LINE that asks for a new Model, and is
       sent to PC Order New (?fromProductRequest=) once every line has a SKU —
       or to PO New, same parameter, when the goods are bought outright
       (2990-0015); a request with a PO says so and links to it. */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';

type Req = Record<string, unknown>;
type Line = Record<string, unknown>;
const line = (over: Line): Line => ({
  id: 'l1', line_no: 1, item_code: null, proposed_model_name: 'Aurora', model_id: null, category: 'SOFA', compartment: '2S', fabric_code: 'LIN-01', seat_size: '22', leg_size: '4',
  qty: 2, unit_price_sen: null, remarks: 'Deeper seat', model: null,
  ...over,
});
const base = (over: Req): Req => ({
  id: 'r1', request_no: 'HC-PDR-2610-001', request_type: 'NEW_PRODUCT', application: 'SHOWROOM', requested_by: 31, requested_by_name: 'Amy Tan',
  special_remarks: 'For the corner', delivery_location_id: 'wh-kl', expected_delivery_date: '2026-10-25', status: 'REQUESTED',
  decision_note: null, decided_by: null, decided_at: null, pco_id: null, po_id: null, created_at: '2026-10-06T02:00:00Z', updated_at: '2026-10-06T02:00:00Z',
  lines: [line({})],
  pco: null, po: null, deliveryLocation: { id: 'wh-kl', code: 'KL', name: 'KL Showroom' },
  supplier_id: null, supplier: null,
  ...over,
});
let requests: Req[] = [];
let approver = false;
const createAsync = vi.fn(async (_b: Req) => ({ ok: true, request: base({ id: 'r-new' }) }));
const updateAsync = vi.fn(async (_b: Req) => ({ ok: true, request: base({}) }));
const withdrawMutate = vi.fn();
const approveMutate = vi.fn();
const rejectMutate = vi.fn();
const bulkApproveAsync = vi.fn(async (list: Array<{ request_no: string }>) => ({ approved: list.map((r) => r.request_no), failed: [] as Array<{ requestNo: string; message: string }>, pendingModels: 0 }));
const buildAsync = vi.fn(async (_b: Req) => ({ ok: true, model: { id: 'm1', modelCode: 'AURORA', created: true }, sku: { id: 's1', code: 'AURORA-2S' }, lineId: 'l1', request: base({ status: 'APPROVED', lines: [line({ item_code: 'AURORA-2S' })] }) }));
const closeMutate = vi.fn();
const reopenMutate = vi.fn();
let files: Array<Record<string, unknown>> = [];
const uploadAsync = vi.fn(async (_b: Req) => ({ ok: true, file: { id: 'f-new' } }));
const removeFileAsync = vi.fn(async (_b: Req) => ({ ok: true }));
let amendments: Array<Record<string, unknown>> = [];
const raiseAsync = vi.fn(async (_b: Req) => ({ ok: true, amendment: { id: 'a1', amendment_no: 'HC-PDR-2610-001/A1' } }));
const decideMutate = vi.fn();

vi.mock('../../vendor/scm/lib/product-request-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/product-request-queries')>()),
  useProductRequests: () => ({ data: { requests, approver, mayRequest: true }, isLoading: false, isError: false, error: null }),
  useProductRequestSupplierOptions: () => ({ data: { suppliers: [{ id: 'sup-1', code: '400-D001', name: 'DIGLANT FURNITURE' }] }, isLoading: false }),
  useProductRequest: (id: string | null) => ({ data: id ? { request: requests.find((r) => r.id === id), approver, mayRequest: true } : undefined, isLoading: false }),
  useCreateProductRequest: () => ({ mutateAsync: createAsync, isPending: false }),
  useUpdateProductRequest: () => ({ mutateAsync: updateAsync, isPending: false }),
  useWithdrawProductRequest: () => ({ mutate: withdrawMutate, isPending: false }),
  useApproveProductRequest: () => ({ mutate: approveMutate, isPending: false }),
  useRejectProductRequest: () => ({ mutate: rejectMutate, isPending: false }),
  useBulkApproveProductRequests: () => ({ mutateAsync: bulkApproveAsync, isPending: false }),
  useCreateModelFromRequest: () => ({ mutateAsync: buildAsync, isPending: false }),
  useCloseProductRequest: () => ({ mutate: closeMutate, isPending: false }),
  useReopenProductRequest: () => ({ mutate: reopenMutate, isPending: false }),
  useProductRequestFiles: (id: string | null) => ({ data: id ? { files } : undefined, isLoading: false }),
  useUploadProductRequestFile: () => ({ mutateAsync: uploadAsync, isPending: false }),
  useDeleteProductRequestFile: () => ({ mutateAsync: removeFileAsync, isPending: false }),
  useProductRequestAmendments: (id: string | null) => ({ data: id ? { amendments } : undefined, isLoading: false }),
  useRaiseProductRequestAmendment: () => ({ mutateAsync: raiseAsync, isPending: false }),
  useDecideProductRequestAmendment: () => ({ mutate: decideMutate, isPending: false }),
}));
vi.mock('../../vendor/scm/lib/mfg-products-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/mfg-products-queries')>()),
  useMfgProducts: () => ({ data: [{ id: 'mfg-1', code: '5530-3S', name: 'SOFA 5530 3 SEATER', category: 'SOFA' }], isLoading: false }),
  useMaintenanceConfig: () => ({ data: { data: { sofaCompartments: ['2S', '3S'], sofaSizes: ['22', '24'], sofaLegHeights: [{ value: '4' }, { value: '6' }], legHeights: [] } } }),
}));
vi.mock('../../vendor/scm/lib/fabric-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/fabric-queries')>()),
  useFabricTrackings: () => ({ data: [{ id: 'f1', fabric_code: 'LIN-01', fabric_description: 'Linen', supplier_code: null, series: null, is_active: true }] }),
}));
vi.mock('../../vendor/scm/lib/inventory-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/inventory-queries')>()),
  useWarehouses: () => ({ data: [{ id: 'wh-kl', code: 'KL', name: 'KL Showroom', location: null }] }),
}));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 31 }, can: () => true }) }));
const confirmFn = vi.fn(async (_o: unknown) => true);
const promptFn = vi.fn(async (_o: unknown) => 'We have 5530 in that fabric' as string | null);
vi.mock('../../vendor/scm/components/ConfirmDialog', () => ({ useConfirm: () => confirmFn, usePrompt: () => promptFn }));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => vi.fn() }));

import { useSearchParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ProductRequests } from './ProductRequests';
import { MobileProductRequests } from '../../mobile/MobileProductRequests';

const PoNewProbe = () => <div>PO New opened from {useSearchParams()[0].get('fromProductRequest')}</div>;

const draw = () => render(
  <MemoryRouter initialEntries={['/scm/product-requests']}>
    <Routes>
      <Route path="/scm/product-requests" element={<ProductRequests />} />
      <Route path="/scm/purchase-consignment-orders/new" element={<div>PC Order New opened</div>} />
      <Route path="/scm/purchase-orders/new" element={<PoNewProbe />} />
    </Routes>
  </MemoryRouter>,
);
const openDetail = (no: string) => fireEvent.click(screen.getByRole('button', { name: no }));

describe('Product Requests — the requester', () => {
  test('raises a two-line request — a new Model and an existing SKU — with the fields the server reads', async () => {
    requests = []; approver = false; createAsync.mockClear();
    draw();
    fireEvent.click(screen.getByRole('button', { name: /New request/ }));
    const dialog = screen.getByRole('dialog', { name: 'New product request' });
    fireEvent.change(within(dialog).getByLabelText('Application'), { target: { value: 'SAMPLE' } });
    fireEvent.change(within(dialog).getByLabelText('Product kind line 1'), { target: { value: 'new' } });
    fireEvent.change(within(dialog).getByLabelText('New Model name line 1'), { target: { value: 'Aurora 2-seater' } });
    fireEvent.change(within(dialog).getByLabelText('Fabric line 1'), { target: { value: 'LIN-01' } });
    fireEvent.change(within(dialog).getByLabelText('Sofa size line 1'), { target: { value: '22' } });
    fireEvent.change(within(dialog).getByLabelText('Leg size line 1'), { target: { value: '4' } });
    fireEvent.change(within(dialog).getByLabelText('Remarks line 1'), { target: { value: 'Deeper seat' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Add line/ }));
    fireEvent.change(within(dialog).getByLabelText('SKU line 2'), { target: { value: '5530-3S' } });
    fireEvent.change(within(dialog).getByLabelText('Qty line 2'), { target: { value: '3' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Add line/ }));
    expect(within(dialog).getByLabelText('SKU line 3')).toBeTruthy();
    fireEvent.click(within(dialog).getByLabelText('Remove line 3'));
    expect(within(dialog).queryByLabelText('SKU line 3')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Delivery location'), { target: { value: 'wh-kl' } });
    fireEvent.change(within(dialog).getByLabelText('Special remarks'), { target: { value: 'For the corner' } });
    /* 方案 C: the supplier the requester agreed with rides the request. */
    fireEvent.change(within(dialog).getByLabelText('Supplier'), { target: { value: 'sup-1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send to the Purchaser' }));
    await waitFor(() => expect(createAsync).toHaveBeenCalledTimes(1));
    expect(createAsync.mock.calls[0][0]).toMatchObject({
      requestType: 'NEW_PRODUCT', application: 'SAMPLE', specialRemarks: 'For the corner', deliveryLocationId: 'wh-kl', supplierId: 'sup-1',
      lines: [
        { itemCode: null, proposedModelName: 'Aurora 2-seater', category: 'SOFA', compartment: null, fabricCode: 'LIN-01', seatSize: '22', legSize: '4', qty: 1, unitPriceSen: null, remarks: 'Deeper seat' },
        { itemCode: '5530-3S', proposedModelName: null, category: 'SOFA', qty: 3 },
      ],
    });
    expect((createAsync.mock.calls[0][0] as { lines: unknown[] }).lines).toHaveLength(2);
  });

  test('a repack names existing SKUs — the SKU picker is the only product field on a line', async () => {
    requests = []; approver = false; createAsync.mockClear();
    draw();
    fireEvent.click(screen.getByRole('button', { name: /New request/ }));
    const dialog = screen.getByRole('dialog', { name: 'New product request' });
    fireEvent.click(within(dialog).getByLabelText('Repack'));
    expect(within(dialog).queryByLabelText('Product kind line 1')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('SKU line 1'), { target: { value: '5530-3S' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send to the Purchaser' }));
    await waitFor(() => expect(createAsync).toHaveBeenCalledTimes(1));
    expect(createAsync.mock.calls[0][0]).toMatchObject({ requestType: 'REPACK', lines: [{ itemCode: '5530-3S', proposedModelName: null, category: 'SOFA' }] });
  });

  test('edits and withdraws their own waiting request; a rejected one shows the note and resends', async () => {
    requests = [base({}), base({ id: 'r2', request_no: 'HC-PDR-2610-002', status: 'REJECTED', decision_note: 'Pick 5530 instead', decided_by: 'Chong' })];
    approver = false; withdrawMutate.mockClear(); updateAsync.mockClear();
    draw();
    openDetail('HC-PDR-2610-001');
    const dialog = screen.getByRole('dialog', { name: 'Product request HC-PDR-2610-001' });
    expect(within(dialog).getByText('Requested')).toBeTruthy();
    expect(within(dialog).getAllByText('Aurora (new)', { exact: false }).length).toBeGreaterThan(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(withdrawMutate).toHaveBeenCalledWith('r1'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Edit' }));
    const edit = screen.getByRole('dialog', { name: 'Edit HC-PDR-2610-001' });
    expect((within(edit).getByLabelText('New Model name line 1') as HTMLInputElement).value).toBe('Aurora');
    fireEvent.change(within(edit).getByLabelText('Qty line 1'), { target: { value: '3' } });
    fireEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateAsync).toHaveBeenCalledTimes(1));
    expect(updateAsync.mock.calls[0][0]).toMatchObject({ id: 'r1', lines: [{ proposedModelName: 'Aurora', qty: 3 }] });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    openDetail('HC-PDR-2610-002');
    const rejected = screen.getByRole('dialog', { name: 'Product request HC-PDR-2610-002' });
    expect(within(rejected).getByText(/Rejected by Chong/)).toBeTruthy();
    expect(within(rejected).getByText(/Pick 5530 instead/)).toBeTruthy();
    expect(within(rejected).getByRole('button', { name: 'Fix and send again' })).toBeTruthy();
    expect(within(rejected).queryByRole('button', { name: 'Approve' })).toBeNull();
  });
});

describe('Product Requests — files (owner 2026-10-15)', () => {
  test('the detail shows the files card; the requester attaches while it waits and sees a decided request keep its files', async () => {
    files = [{ id: 'f1', file_name: 'quotation.pdf', mime: 'application/pdf', size_bytes: 20480, sort_no: 1, created_at: '2026-10-15T01:00:00Z' }];
    requests = [base({}), base({ id: 'r3', request_no: 'HC-PDR-2610-003', status: 'APPROVED' })];
    approver = false; uploadAsync.mockClear();
    draw();
    openDetail('HC-PDR-2610-001');
    let dialog = screen.getByRole('dialog', { name: 'Product request HC-PDR-2610-001' });
    expect(within(dialog).getByText('quotation.pdf')).toBeTruthy();
    expect(within(dialog).getByLabelText('Attach a file')).toBeTruthy();
    expect(within(dialog).getByLabelText('Remove quotation.pdf')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    openDetail('HC-PDR-2610-003');
    dialog = screen.getByRole('dialog', { name: 'Product request HC-PDR-2610-003' });
    expect(within(dialog).getByLabelText('Attach a file')).toBeTruthy();
    expect(within(dialog).queryByLabelText('Remove quotation.pdf')).toBeNull();
  });

  test('files picked on the new-request form are uploaded once the request exists', async () => {
    requests = []; approver = false; createAsync.mockClear(); uploadAsync.mockClear();
    draw();
    fireEvent.click(screen.getByRole('button', { name: /New request/ }));
    const dialog = screen.getByRole('dialog', { name: 'New product request' });
    fireEvent.change(within(dialog).getByLabelText('SKU line 1'), { target: { value: '5530-3S' } });
    const picker = within(dialog).getByLabelText('Pick files to attach') as HTMLInputElement;
    const quote = new File(['%PDF-1.4 q'], 'quotation.pdf', { type: 'application/pdf' });
    /* A real browser empties `files` the moment `value` is reset to '' — the
       handler must read the list BEFORE resetting (owner 2026-10-15: 选了 PDF 之后是空的). */
    let served: File[] = [quote];
    Object.defineProperty(picker, 'files', { configurable: true, get: () => served });
    Object.defineProperty(picker, 'value', { configurable: true, get: () => '', set: (v: string) => { if (v === '') served = []; } });
    fireEvent.change(picker);
    expect(within(dialog).getByText('quotation.pdf')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send to the Purchaser' }));
    await waitFor(() => expect(uploadAsync).toHaveBeenCalledTimes(1));
    expect(uploadAsync.mock.calls[0][0]).toMatchObject({ id: 'r-new', file: { name: 'quotation.pdf', mime: 'application/pdf' } });
  });
});

describe('Product Requests — the Purchaser', () => {
  test('approves, rejects with a note, builds the Model + SKU per line, then is sent to PC Order New once every line has a SKU', async () => {
    requests = [
      base({ id: 'r1', requested_by: 99 }),
      base({ id: 'r3', request_no: 'HC-PDR-2610-003', requested_by: 99, status: 'APPROVED', lines: [line({}), line({ id: 'l2', line_no: 2, item_code: '5530-3S', proposed_model_name: null, qty: 3 })] }),
      base({ id: 'r4', request_no: 'HC-PDR-2610-004', requested_by: 99, status: 'APPROVED', lines: [line({ item_code: 'AURORA-2S', proposed_model_name: null })] }),
    ];
    approver = true; approveMutate.mockClear(); rejectMutate.mockClear(); buildAsync.mockClear(); promptFn.mockClear();
    draw();
    expect(screen.getAllByText('Amy Tan').length).toBeGreaterThan(0);
    openDetail('HC-PDR-2610-001');
    let dialog = screen.getByRole('dialog', { name: 'Product request HC-PDR-2610-001' });
    expect(within(dialog).queryByRole('button', { name: 'Withdraw' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(approveMutate).toHaveBeenCalledTimes(1));
    expect(approveMutate.mock.calls[0][0]).toMatchObject({ id: 'r1' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject…' }));
    await waitFor(() => expect(rejectMutate).toHaveBeenCalledWith({ id: 'r1', note: 'We have 5530 in that fabric' }));
    expect((promptFn.mock.calls[0][0] as { input: { required: boolean } }).input.required).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    openDetail('HC-PDR-2610-003');
    dialog = screen.getByRole('dialog', { name: 'Product request HC-PDR-2610-003' });
    expect(within(dialog).queryByRole('button', { name: 'Raise PC Order' })).toBeNull();
    const buildButtons = within(dialog).getAllByRole('button', { name: 'Create Model + SKU' });
    expect(buildButtons).toHaveLength(1);
    fireEvent.click(buildButtons[0]);
    const build = screen.getByRole('dialog', { name: 'Create Model and SKU' });
    fireEvent.change(within(build).getByLabelText('Model code'), { target: { value: 'aurora' } });
    fireEvent.click(within(build).getByRole('button', { name: 'Create Model + SKU' }));
    await waitFor(() => expect(buildAsync).toHaveBeenCalledTimes(1));
    expect(buildAsync.mock.calls[0][0]).toMatchObject({ id: 'r3', lineId: 'l1', modelCode: 'AURORA', skuCode: null, name: 'Aurora' });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    openDetail('HC-PDR-2610-004');
    dialog = screen.getByRole('dialog', { name: 'Product request HC-PDR-2610-004' });
    expect(within(dialog).queryByRole('button', { name: 'Create Model + SKU' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Raise PC Order' }));
    expect(await screen.findByText('PC Order New opened')).toBeTruthy();
  });

  test('2990-0015: an approved request whose lines all have a SKU also raises a Purchase Order; one with a PO shows and links it', async () => {
    requests = [
      base({ id: 'r3', request_no: 'HC-PDR-2610-003', requested_by: 99, status: 'APPROVED', lines: [line({}), line({ id: 'l2', line_no: 2, item_code: '5530-3S', proposed_model_name: null })] }),
      base({ id: 'r4', request_no: 'HC-PDR-2610-004', requested_by: 99, status: 'APPROVED', lines: [line({ item_code: 'AURORA-2S', proposed_model_name: null })] }),
      base({ id: 'r5', request_no: 'HC-PDR-2610-005', requested_by: 99, status: 'PO_ISSUED', po_id: 'po-1', po: { id: 'po-1', poNumber: 'HC-PO-2610-007', status: 'SUBMITTED', expectedAt: null }, lines: [line({ item_code: 'AURORA-2S', proposed_model_name: null })] }),
    ];
    approver = true;
    draw();
    expect(screen.getByText('HC-PO-2610-007')).toBeTruthy();
    openDetail('HC-PDR-2610-003');
    let dialog = screen.getByRole('dialog', { name: 'Product request HC-PDR-2610-003' });
    expect(within(dialog).queryByRole('button', { name: 'Raise PO' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    openDetail('HC-PDR-2610-005');
    dialog = screen.getByRole('dialog', { name: 'Product request HC-PDR-2610-005' });
    expect(within(dialog).getByText('PO raised')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Raise PO' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Raise PC Order' })).toBeNull();
    expect(within(dialog).getByRole('link', { name: 'Open HC-PO-2610-007 →' }).getAttribute('href')).toBe('/scm/purchase-orders/po-1');
    expect(within(dialog).getByRole('button', { name: 'Close request' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    openDetail('HC-PDR-2610-004');
    dialog = screen.getByRole('dialog', { name: 'Product request HC-PDR-2610-004' });
    expect(within(dialog).getByRole('button', { name: 'Raise PC Order' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Raise PO' }));
    expect(await screen.findByText('PO New opened from r4')).toBeTruthy();
  });

  test('a built line links its SKU code to the new catalogue Model; an unbuilt line stays plain text', () => {
    requests = [base({ id: 'r1', request_no: 'HC-PDR-2610-001', status: 'APPROVED', lines: [
      line({ id: 'l1', line_no: 1, item_code: 'AURORA-2S', proposed_model_name: 'Aurora', model_id: 'm1', model: { id: 'm1', modelCode: 'AURORA', name: 'Aurora' } }),
      line({ id: 'l2', line_no: 2, item_code: null, proposed_model_name: 'Nimbus', model: null }),
    ] })];
    approver = true;
    draw();
    openDetail('HC-PDR-2610-001');
    const dialog = screen.getByRole('dialog', { name: 'Product request HC-PDR-2610-001' });
    const link = within(dialog).getByRole('link', { name: 'AURORA-2S' });
    expect(link.getAttribute('href')).toBe('/scm/product-models/m1');
    expect(within(dialog).queryByRole('link', { name: 'Nimbus (new)' })).toBeNull();
    expect(within(dialog).getAllByText('Nimbus (new)', { exact: false }).length).toBeGreaterThan(0);
  });
});

describe('Product Requests — a request closed by mistake (2990-PDR-2612-003)', () => {
  const pco = { id: 'pco-1', pcNumber: 'HC-PCO-2612-012', status: 'SUBMITTED', expectedAt: null };
  const closed = (over: Record<string, unknown>) => base({ id: 'r1', request_no: 'HC-PDR-2610-001', status: 'CLOSED', ...over });
  const phone = () => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><MobileProductRequests openId="r1" onBack={() => {}} /></MemoryRouter></QueryClientProvider>);
  beforeEach(() => { confirmFn.mockClear(); reopenMutate.mockClear(); });

  test('the Purchaser reopens it on the desktop, told which order it goes back to; the requester gets no button', async () => {
    requests = [closed({ pco_id: 'pco-1', pco })];
    approver = true;
    const { unmount } = draw();
    openDetail('HC-PDR-2610-001');
    fireEvent.click(screen.getByRole('button', { name: 'Reopen request' }));
    await waitFor(() => expect(reopenMutate).toHaveBeenCalledWith({ id: 'r1' }));
    expect(confirmFn).toHaveBeenCalledWith(expect.objectContaining({ title: 'Reopen HC-PDR-2610-001?', body: expect.stringContaining('HC-PCO-2612-012') }));
    expect(screen.queryByRole('button', { name: 'Close request' })).toBeNull();
    unmount();

    approver = false;
    draw();
    openDetail('HC-PDR-2610-001');
    expect(screen.queryByRole('button', { name: 'Reopen request' })).toBeNull();
  });

  test('on the phone too, and a cancelled order means it goes back to Approved; an open request has no Reopen', async () => {
    requests = [closed({ pco_id: 'pco-1', pco: { ...pco, status: 'CANCELLED' } })];
    approver = true;
    const { unmount } = phone();
    fireEvent.click(screen.getByRole('button', { name: 'Reopen request' }));
    await waitFor(() => expect(reopenMutate).toHaveBeenCalledWith({ id: 'r1' }));
    expect(confirmFn).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('goes back to Approved') }));
    unmount();

    requests = [closed({ status: 'APPROVED' })];
    phone();
    expect(screen.queryByRole('button', { name: 'Reopen request' })).toBeNull();
  });
});

describe('Product Requests — amendment (2990-0080)', () => {
  const skuLine = line({ id: 'l1', item_code: '5530-3S', proposed_model_name: null, qty: 2, unit_price_sen: 100000 });
  const amendButton = () => screen.queryByRole('button', { name: 'Amend' });

  test('Amend shows on an approved request or one with its order, and not while one waits or before approval', () => {
    approver = false;
    for (const [status, shown] of [['APPROVED', true], ['PCO_ISSUED', true], ['PO_ISSUED', true], ['REQUESTED', false], ['CLOSED', false]] as const) {
      requests = [base({ status, lines: [skuLine] })]; amendments = [];
      const { unmount } = draw();
      openDetail('HC-PDR-2610-001');
      expect(!!amendButton(), status).toBe(shown);
      unmount();
    }
    requests = [base({ status: 'APPROVED', lines: [skuLine] })];
    amendments = [{ id: 'a1', amendment_no: 'HC-PDR-2610-001/A1', status: 'REQUESTED', reason: null, old_lines: [], new_lines: [], requested_by: 31, requested_by_name: 'Amy Tan', requested_at: '2026-12-16T00:00:00Z', decided_by: null, decided_at: null, decision_note: null, po_amendment_no: null }];
    const { unmount } = draw();
    openDetail('HC-PDR-2610-001');
    expect(amendButton()).toBeNull();
    unmount();
  });

  test('the amendment sends the changed qty with the kept line id', async () => {
    approver = false; amendments = []; raiseAsync.mockClear();
    requests = [base({ status: 'PCO_ISSUED', lines: [skuLine] })];
    draw();
    openDetail('HC-PDR-2610-001');
    fireEvent.click(amendButton()!);
    const dialog = screen.getByRole('dialog', { name: 'Amend HC-PDR-2610-001' });
    fireEvent.change(within(dialog).getByLabelText('Qty line 1'), { target: { value: '3' } });
    fireEvent.change(within(dialog).getByLabelText('Reason for the amendment'), { target: { value: 'Customer wants 3' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send amendment' }));
    await waitFor(() => expect(raiseAsync).toHaveBeenCalledTimes(1));
    expect(raiseAsync.mock.calls[0][0]).toEqual({
      requestId: 'r1', reason: 'Customer wants 3',
      lines: [{ id: 'l1', itemCode: '5530-3S', qty: 3, unitPriceSen: 100000, remarks: 'Deeper seat' }],
    });
  });

  test('the Purchaser approves a waiting amendment', async () => {
    approver = true; decideMutate.mockClear();
    requests = [base({ status: 'APPROVED', lines: [skuLine] })];
    amendments = [{ id: 'a1', amendment_no: 'HC-PDR-2610-001/A1', status: 'REQUESTED', reason: 'Customer wants 3', old_lines: [{ id: 'l1', line_no: 1, item_code: '5530-3S', qty: 2, unit_price_sen: 100000, remarks: null }], new_lines: [{ id: 'l1', line_no: 1, item_code: '5530-3S', qty: 3, unit_price_sen: 100000, remarks: null }], requested_by: 31, requested_by_name: 'Amy Tan', requested_at: '2026-12-16T00:00:00Z', decided_by: null, decided_at: null, decision_note: null, po_amendment_no: null }];
    draw();
    openDetail('HC-PDR-2610-001');
    expect(screen.getByText('5530-3S x2 → 5530-3S x3')).toBeTruthy();
    const row = screen.getByText('HC-PDR-2610-001/A1').parentElement!;
    fireEvent.click(within(row).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(decideMutate).toHaveBeenCalledTimes(1));
    expect(decideMutate.mock.calls[0][0]).toEqual({ id: 'a1', action: 'approve', note: null });
  });
});

describe('Product Requests — bulk approve (owner 2026-12-18)', () => {
  test('the Purchaser ticks several waiting requests and approves them in one go; a request past waiting cannot be ticked', async () => {
    requests = [
      base({ id: 'r1', requested_by: 99 }),
      base({ id: 'r2', request_no: 'HC-PDR-2610-002', requested_by: 99 }),
      base({ id: 'r3', request_no: 'HC-PDR-2610-003', requested_by: 99, status: 'APPROVED' }),
    ];
    approver = true; bulkApproveAsync.mockClear(); confirmFn.mockClear();
    draw();
    expect(screen.queryByRole('button', { name: /selected$/ })).toBeNull();
    expect((screen.getByRole('checkbox', { name: 'HC-PDR-2610-003' }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'HC-PDR-2610-001' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'HC-PDR-2610-002' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve 2 selected' }));
    await waitFor(() => expect(bulkApproveAsync).toHaveBeenCalledTimes(1));
    expect((confirmFn.mock.calls[0][0] as { title: string }).title).toBe('Approve 2 requests?');
    expect(bulkApproveAsync.mock.calls[0][0].map((r) => r.request_no)).toEqual(['HC-PDR-2610-001', 'HC-PDR-2610-002']);
    await waitFor(() => expect(screen.queryByRole('button', { name: /selected$/ })).toBeNull());
  });

  test('a requester sees no tick boxes', () => {
    requests = [base({ id: 'r1' })];
    approver = false;
    draw();
    expect(screen.queryByRole('checkbox', { name: 'HC-PDR-2610-001' })).toBeNull();
  });

  test('the Purchaser ticks several waiting requests and rejects them with one reason', async () => {
    requests = [
      base({ id: 'r1', requested_by: 99 }),
      base({ id: 'r2', request_no: 'HC-PDR-2610-002', requested_by: 99 }),
    ];
    approver = true; rejectMutate.mockClear(); promptFn.mockClear();
    draw();
    fireEvent.click(screen.getByRole('checkbox', { name: 'HC-PDR-2610-001' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'HC-PDR-2610-002' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reject 2 selected' }));
    await waitFor(() => expect(rejectMutate).toHaveBeenCalledTimes(2));
    expect((promptFn.mock.calls[0][0] as { title: string }).title).toBe('Reject 2 requests?');
    expect(rejectMutate.mock.calls.map((c) => c[0])).toEqual([
      { id: 'r1', note: 'We have 5530 in that fabric' },
      { id: 'r2', note: 'We have 5530 in that fabric' },
    ]);
    await waitFor(() => expect(screen.queryByRole('button', { name: /selected$/ })).toBeNull());
  });
});

describe('Product Requests — search (2990-0091)', () => {
  const NOS = ['2990-PDR-2612-001', '2990-PDR-2612-002', '2990-PDR-2612-003'];
  const seed = () => {
    requests = [
      base({ id: 'r1', request_no: NOS[0] }),
      base({ id: 'r2', request_no: NOS[1], status: 'PCO_ISSUED', pco_id: 'p1', pco: { id: 'p1', pcNumber: '2990-PCO-2612-007', status: 'SUBMITTED', expectedAt: null } }),
      base({ id: 'r3', request_no: NOS[2], status: 'PO_ISSUED', po_id: 'o1', po: { id: 'o1', poNumber: '2990-PO-2612-019', status: 'SUBMITTED', expectedAt: null } }),
    ];
    approver = true;
  };
  const cases: Array<[string, string, string[]]> = [
    ['PDR no.', 'pdr-2612-001', [NOS[0]]],
    ['status', 'po raised', [NOS[2]]],
    ['PCO no.', 'pco-2612-007', [NOS[1]]],
    ['PO no.', ' PO-2612-019 ', [NOS[2]]],
    ['nothing', 'zzz', []],
  ];

  test.each(cases)('desktop finds by %s', async (_what, term, want) => {
    seed();
    draw();
    fireEvent.change(screen.getByPlaceholderText('Search PDR no., status, PCO or PO no.'), { target: { value: term } });
    await waitFor(() => expect(NOS.filter((n) => screen.queryByRole('button', { name: n }))).toEqual(want));
  });

  test('a ticked request the search hides is not in the bulk approve', async () => {
    seed();
    draw();
    fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(NOS[0]) }));
    expect(screen.getByRole('button', { name: 'Approve 1 selected' })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Search PDR no., status, PCO or PO no.'), { target: { value: 'pco-2612' } });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve 1 selected' })).toBeNull());
  });

  test.each(cases)('phone finds by %s', (_what, term, want) => {
    seed();
    render(<MemoryRouter><MobileProductRequests openId={null} onBack={() => {}} /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Search product requests'), { target: { value: term } });
    expect(NOS.filter((n) => screen.queryByText(n, { exact: false }))).toEqual(want);
  });

  const PLACEHOLDER = 'Search PDR no., status, PCO or PO no.';
  const typeSearch = (term: string) => {
    const box = screen.getByPlaceholderText(PLACEHOLDER);
    fireEvent.change(box, { target: { value: term } });
    fireEvent.keyDown(box, { key: 'Enter' });
  };
  const tick = (no: string) => screen.getByRole<HTMLInputElement>('checkbox', { name: no });

  test.each(['Approve', 'Reject'])('bulk %s keeps the ticks the search hides', async (action) => {
    requests = [base({ id: 'r1', request_no: NOS[0] }), base({ id: 'r2', request_no: NOS[1] })];
    approver = true;
    draw();
    fireEvent.click(tick(NOS[0]));
    typeSearch(NOS[1]);
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: NOS[0] })).toBeNull());
    fireEvent.click(tick(NOS[1]));
    fireEvent.click(screen.getByRole('button', { name: `${action} 1 selected` }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /selected$/ })).toBeNull());
    typeSearch('');
    await waitFor(() => expect(tick(NOS[0]).checked).toBe(true));
    expect(tick(NOS[1]).checked).toBe(false);
  });

  test('Reset shows while a search is on and clears it', async () => {
    seed();
    draw();
    expect(screen.queryByTitle('Clear all filters and search')).toBeNull();
    typeSearch('pco-2612-007');
    fireEvent.click(await screen.findByTitle('Clear all filters and search'));
    await waitFor(() => expect(NOS.filter((n) => screen.queryByRole('button', { name: n }))).toEqual(NOS));
    expect(screen.getByPlaceholderText<HTMLInputElement>(PLACEHOLDER).value).toBe('');
  });

  test('the phone keeps the search and the filter after opening a request and going back', () => {
    seed();
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><MobileProductRequests openId={null} onBack={() => {}} /></MemoryRouter></QueryClientProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Approved' }));
    fireEvent.change(screen.getByLabelText('Search product requests'), { target: { value: 'pco-2612-007' } });
    fireEvent.click(screen.getByRole('button', { name: new RegExp(NOS[1]) }));
    expect(screen.queryByLabelText('Search product requests')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Back/ }));
    expect(screen.getByLabelText<HTMLInputElement>('Search product requests').value).toBe('pco-2612-007');
    expect(screen.getByRole('button', { name: 'Approved' }).getAttribute('aria-pressed')).toBe('true');
  });
});
