import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Answer = (value: unknown) => void;
const slip = vi.hoisted(() => ({ uploads: [] as ((v: unknown) => void)[], reads: [] as ((v: unknown) => void)[] }));

vi.mock('../lib/slip', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  uploadSlipFull: () => new Promise((done: Answer) => { slip.uploads.push(done); }),
  scanPaymentReceipt: () => new Promise((done: Answer) => { slip.reads.push(done); }),
}));
vi.mock('../lib/sales-order-queries', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useSalesOrderPayments: () => ({ data: [], isLoading: false }),
}));
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => ({ can: () => false, user: { permissions: [] } }) }));
vi.mock('../lib/auth', () => ({ useAuth: () => ({ staff: null }) }));
vi.mock('../lib/admin-queries', () => ({ useStaff: () => ({ data: [] }), usePickableStaff: () => ({ data: [] }) }));
vi.mock('../lib/so-dropdown-options-queries', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useSoDropdownOptions: () => ({ data: undefined }),
}));
vi.mock('./NotifyDialog', () => ({ useNotify: () => vi.fn() }));
vi.mock('./ConfirmDialog', () => ({ useConfirm: () => vi.fn(), usePrompt: () => vi.fn() }));
vi.mock('../../../lib/unsavedWork', () => ({ useUnsavedWork: () => undefined }));

import { PaymentsTable, newPaymentDraft, type PaymentDraft } from './PaymentsTable';

const noMatch = { paymentMethodMatch: null, bankMatch: null, installmentPlanMatch: null, onlineTypeMatch: null, amountRm: null, paidAt: null };
let now: PaymentDraft[] = [];

function NewOrder({ rows }: { rows: PaymentDraft[] }) {
  const [payments, setPayments] = useState(rows);
  now = payments;
  return <PaymentsTable docNo={null} payments={payments} onChange={setPayments} grandTotalSen={500_000} slipUpload />;
}
const open = (count: number) => render(
  <QueryClientProvider client={new QueryClient()}>
    <NewOrder rows={Array.from({ length: count }, () => ({ ...newPaymentDraft(), amountSen: 10_000 }))} />
  </QueryClientProvider>,
);
const choosePhoto = (row: number) => {
  const inputs = document.querySelectorAll<HTMLInputElement>('input[type="file"][accept*="pdf"]');
  fireEvent.change(inputs[row], { target: { files: [new File(['x'], `photo-${row}.jpg`, { type: 'image/jpeg' })] } });
};
const settle = (done: Answer, value: unknown) => act(async () => { done(value); });

beforeEach(() => { slip.uploads.length = 0; slip.reads.length = 0; now = []; });
afterEach(cleanup);

describe('a photo slip on a payment of a new order', () => {
  it('stays attached when the reading of the photo finishes after the upload', async () => {
    open(1);
    choosePhoto(0);
    await settle(slip.uploads[0], { uploadSessionId: 'sess-1' });
    expect(now[0].slipUploadSessionId).toBe('sess-1');
    await settle(slip.reads[0], { ...noMatch, approvalCode: 'A1' });
    expect(now[0]).toMatchObject({ slipUploadSessionId: 'sess-1', approvalCode: 'A1' });
  });

  it('two payments uploading at the same time both keep their slip', async () => {
    open(2);
    choosePhoto(0);
    choosePhoto(1);
    await act(async () => { slip.uploads[0]({ uploadSessionId: 'sess-1' }); slip.uploads[1]({ uploadSessionId: 'sess-2' }); });
    expect(now.map((d) => d.slipUploadSessionId)).toEqual(['sess-1', 'sess-2']);
  });

  it('a payment added while the photo is being read does not disappear', async () => {
    open(2);
    choosePhoto(0);
    fireEvent.click(screen.getByRole('button', { name: /add payment/i }));
    expect(now).toHaveLength(3);
    await settle(slip.reads[0], { ...noMatch, approvalCode: 'A1' });
    expect(now).toHaveLength(3);
  });
});
