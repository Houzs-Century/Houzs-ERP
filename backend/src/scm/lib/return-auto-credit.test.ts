import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadDeliveryInvoiceFlow = vi.fn();
const companiesWithFlowOn = vi.fn();
vi.mock('./delivery-invoice-settings', () => ({
  loadDeliveryInvoiceFlow: (...a: unknown[]) => loadDeliveryInvoiceFlow(...a),
  companiesWithFlowOn: (...a: unknown[]) => companiesWithFlowOn(...a),
}));
const loadReturnCredit = vi.fn();
vi.mock('./cn-from-return', async (orig) => ({ ...(await orig<Record<string, unknown>>()), loadReturnCredit: (...a: unknown[]) => loadReturnCredit(...a) }));
vi.mock('./doc-no', () => ({ companyCodeById: async () => '2990' }));
vi.mock('./my-time', async (orig) => ({ ...(await orig<Record<string, unknown>>()), todayMyt: () => '2026-12-20' }));
const insertCreditNote = vi.fn();
const postCreditNote = vi.fn();
vi.mock('../../acc/credit-notes', () => ({
  insertCreditNote: (...a: unknown[]) => insertCreditNote(...a),
  postCreditNote: (...a: unknown[]) => postCreditNote(...a),
}));
const checkKnockOff = vi.fn();
const writePlan = vi.fn();
const carryOutPlan = vi.fn();
vi.mock('../../acc/credit-note-allocations', () => ({
  checkKnockOff: (...a: unknown[]) => checkKnockOff(...a),
  writePlan: (...a: unknown[]) => writePlan(...a),
  carryOutPlan: (...a: unknown[]) => carryOutPlan(...a),
  customerParty: (k: unknown) => ({ owner: 'customer', customer: k, kinds: ['SI'] }),
}));
const sisOwing = vi.fn();
vi.mock('../../acc/credit-note-si', () => ({ sisOwing: (...a: unknown[]) => sisOwing(...a) }));
vi.mock('../../acc/rules', () => ({ resolveRoles: async () => ({ SALES_RETURNS: '510-0000' }) }));

import {
  RETURN_CREDIT_WAIT_DAYS, autoCreditReturn, autoCreditReturnBestEffort, dueReturnsForCredit, planReturnCredits, returnCreditWindow,
  returnNoteDate, sweepReturnCredits,
} from './return-auto-credit';
import type { PricedReturnLine } from './cn-from-return';
import { fakeSb } from './fake-postgrest';

const line = (over: Partial<PricedReturnLine>): PricedReturnLine => ({
  returnItemId: 'ri-1', itemCode: 'SOFA-1', description: 'Sofa', qtyReturned: 1, creditedQty: 0, remainingQty: 1,
  unitSen: 30000, invoiceIds: ['si-1'], ...over,
});

const sbWithReturnDate = (returnDate: string | null) => ({
  from: (table: string) => {
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq']) b[m] = () => b;
    b.maybeSingle = async () => (table === 'delivery_returns' ? { data: { return_date: returnDate }, error: null } : { data: null, error: null });
    return b;
  },
});

const credit = (lines: PricedReturnLine[], status = 'RECEIVED', cancelledNotes: Array<{ id: string; note_number: string }> = []) => ({
  ok: true,
  value: {
    ret: { id: 'dr-1', return_number: '2990-DR-2612-004', status, delivery_order_id: 'do-1', do_doc_no: null, debtor_name: 'ALI' },
    lines, invoice: { id: 'si-1', invoice_number: '2990-SI-2612-010', so_doc_no: '2990-SO-2611-001' }, soDocNo: '2990-SO-2611-001', notes: [], cancelledNotes, state: 'AWAITING',
  },
});

const owing = (owedSen: number, status = 'POSTED') => ({
  ok: true,
  value: new Map([['si-1', { id: 'si-1', number: '2990-SI-2612-010', soDocNo: '2990-SO-2611-001', status, owedSen, customer: { code: 'C-1', name: 'ALI' } }]]),
});

beforeEach(() => {
  vi.clearAllMocks();
  loadDeliveryInvoiceFlow.mockResolvedValue({ ok: true, settings: { enabled: true, fromDate: '2026-12-15' } });
  insertCreditNote.mockResolvedValue({ ok: true, note: { id: 'cn-1', note_number: '2990-CN-2612-001', status: 'DRAFT', kind: 'CN' } });
  postCreditNote.mockResolvedValue({ ok: true, jeNo: 'JE-1', status: 'posted' });
  checkKnockOff.mockResolvedValue({ ok: true, numbers: new Map() });
  writePlan.mockResolvedValue({ ok: true });
  carryOutPlan.mockResolvedValue({ ok: true, applied: [{ kind: 'SI', id: 'si-1', number: '2990-SI-2612-010', appliedSen: 20000 }], notApplied: [] });
});

describe('planReturnCredits', () => {
  it('prices each line at its invoice price for the units still uncredited, one group per invoice', () => {
    const groups = planReturnCredits([
      line({ returnItemId: 'a', remainingQty: 2, unitSen: 1000.5 }),
      line({ returnItemId: 'b', invoiceIds: ['si-2'], unitSen: 500 }),
      line({ returnItemId: 'c', unitSen: null }),
      line({ returnItemId: 'd', remainingQty: 0 }),
      line({ returnItemId: 'e', unitSen: 0 }),
    ], 'si-1');
    expect(groups).toEqual([
      { invoiceId: 'si-1', totalSen: 2001, lines: [{ returnItemId: 'a', qty: 2, amountSen: 2001, description: 'SOFA-1 Sofa' }] },
      { invoiceId: 'si-2', totalSen: 500, lines: [{ returnItemId: 'b', qty: 1, amountSen: 500, description: 'SOFA-1 Sofa' }] },
    ]);
  });

  it('puts a line billed by two invoices with the preferred one', () => {
    const groups = planReturnCredits([line({ invoiceIds: ['si-2', 'si-1'] })], 'si-1');
    expect(groups.map((g) => g.invoiceId)).toEqual(['si-1']);
    expect(planReturnCredits([line({ invoiceIds: ['si-2', 'si-3'] })], 'si-1').map((g) => g.invoiceId)).toEqual(['si-2']);
  });
});

describe('returnNoteDate', () => {
  it('is the return day, never a day still to come', () => {
    expect(returnNoteDate('2026-12-18', '2026-12-20')).toBe('2026-12-18');
    expect(returnNoteDate('2026-12-25', '2026-12-20')).toBe('2026-12-20');
    expect(returnNoteDate(null, '2026-12-20')).toBe('2026-12-20');
  });
});

describe('autoCreditReturn', () => {
  it('does nothing while the flow is off', async () => {
    loadDeliveryInvoiceFlow.mockResolvedValue({ ok: true, settings: { enabled: false, fromDate: '2026-12-15' } });
    const r = await autoCreditReturn(sbWithReturnDate('2026-12-18'), { companyId: 2, returnId: 'dr-1', actor: 'Amy' });
    expect(r).toEqual({ ok: true, status: 'flow_off' });
    expect(loadReturnCredit).not.toHaveBeenCalled();
    expect(insertCreditNote).not.toHaveBeenCalled();
  });

  it('leaves a return dated before the start day to Finance', async () => {
    const r = await autoCreditReturn(sbWithReturnDate('2026-12-10'), { companyId: 2, returnId: 'dr-1', actor: 'Amy' });
    expect(r).toEqual({ ok: true, status: 'flow_off' });
    expect(insertCreditNote).not.toHaveBeenCalled();
  });

  it('raises, posts and knocks off the invoice as much as it still owes', async () => {
    loadReturnCredit.mockResolvedValue(credit([line({ unitSen: 30000 })]));
    sisOwing.mockResolvedValue(owing(20000));
    const r = await autoCreditReturn(sbWithReturnDate('2026-12-18'), { companyId: 2, returnId: 'dr-1', actor: 'Amy' });
    expect(insertCreditNote).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      companyId: 2, kind: 'CN', party: { code: 'C-1', name: 'ALI' }, soDocNo: '2990-SO-2611-001', salesInvoiceId: 'si-1',
      deliveryReturnId: 'dr-1', sourceDocNo: '2990-DR-2612-004', noteDate: '2026-12-18', createdBy: 'Amy',
      lines: [{ description: 'SOFA-1 Sofa', code: '510-0000', amountSen: 30000, returnItemId: 'ri-1', qty: 1 }],
    }));
    expect(writePlan).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ noteId: 'cn-1', targets: [{ kind: 'SI', id: 'si-1', amountSen: 20000 }] }));
    expect(postCreditNote).toHaveBeenCalled();
    expect(carryOutPlan).toHaveBeenCalledWith(expect.anything(), { companyId: 2, note: expect.objectContaining({ id: 'cn-1', status: 'POSTED' }) });
    expect(r).toEqual({ ok: true, status: 'credited', notes: [{ noteNumber: '2990-CN-2612-001', invoiceNumber: '2990-SI-2612-010', totalSen: 30000, posted: true, appliedSen: 20000, problem: null }] });
  });

  it('keeps the whole credit with the customer when the invoice owes nothing', async () => {
    loadReturnCredit.mockResolvedValue(credit([line({})]));
    sisOwing.mockResolvedValue(owing(0, 'PAID'));
    const r = await autoCreditReturn(sbWithReturnDate('2026-12-18'), { companyId: 2, returnId: 'dr-1', actor: null });
    expect(insertCreditNote).toHaveBeenCalledTimes(1);
    expect(writePlan).not.toHaveBeenCalled();
    expect(postCreditNote).toHaveBeenCalledTimes(1);
    expect(carryOutPlan).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: true, status: 'credited', notes: [{ posted: true, appliedSen: 0 }] });
  });

  it('skips units another note took first', async () => {
    loadReturnCredit.mockResolvedValue(credit([line({})]));
    sisOwing.mockResolvedValue(owing(30000));
    insertCreditNote.mockResolvedValue({ ok: false, reason: 'over_return_credit: line credits more than came back' });
    const r = await autoCreditReturn(sbWithReturnDate('2026-12-18'), { companyId: 2, returnId: 'dr-1', actor: null });
    expect(r).toEqual({ ok: true, status: 'nothing_to_credit' });
    expect(postCreditNote).not.toHaveBeenCalled();
  });

  it('credits nothing for a cancelled return or one with nothing invoiced left', async () => {
    loadReturnCredit.mockResolvedValue(credit([line({})], 'CANCELLED'));
    expect(await autoCreditReturn(sbWithReturnDate('2026-12-18'), { companyId: 2, returnId: 'dr-1', actor: null })).toEqual({ ok: true, status: 'cancelled' });
    loadReturnCredit.mockResolvedValue(credit([line({ remainingQty: 0 })]));
    expect(await autoCreditReturn(sbWithReturnDate('2026-12-18'), { companyId: 2, returnId: 'dr-1', actor: null })).toEqual({ ok: true, status: 'nothing_to_credit' });
    expect(insertCreditNote).not.toHaveBeenCalled();
  });

  it('leaves a return whose note someone cancelled to Finance', async () => {
    const was = [{ id: 'cn-0', note_number: '2990-CN-2612-000' }];
    loadReturnCredit.mockResolvedValue(credit([line({})], 'RECEIVED', was));
    expect(await autoCreditReturn(sbWithReturnDate('2026-12-18'), { companyId: 2, returnId: 'dr-1', actor: null })).toEqual({ ok: true, status: 'note_cancelled' });
    loadReturnCredit.mockResolvedValue(credit([line({ remainingQty: 0 })], 'RECEIVED', was));
    expect(await autoCreditReturn(sbWithReturnDate('2026-12-18'), { companyId: 2, returnId: 'dr-1', actor: null })).toEqual({ ok: true, status: 'nothing_to_credit' });
    expect(insertCreditNote).not.toHaveBeenCalled();
  });

  it('leaves the note unposted, and says so, when its knock-off cannot be saved', async () => {
    loadReturnCredit.mockResolvedValue(credit([line({})]));
    sisOwing.mockResolvedValue(owing(30000));
    writePlan.mockResolvedValue({ ok: false, reason: 'db down' });
    const r = await autoCreditReturn(sbWithReturnDate('2026-12-18'), { companyId: 2, returnId: 'dr-1', actor: null });
    expect(postCreditNote).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: true, status: 'credited', notes: [{ posted: false, problem: 'knock-off not saved: db down' }] });
  });
});

describe('autoCreditReturnBestEffort', () => {
  it('never throws and never runs without a company', async () => {
    expect(await autoCreditReturnBestEffort(sbWithReturnDate('2026-12-18'), { companyId: null, returnId: 'dr-1', actor: null })).toBeNull();
    loadDeliveryInvoiceFlow.mockRejectedValue(new Error('boom'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await autoCreditReturnBestEffort(sbWithReturnDate('2026-12-18'), { companyId: 2, returnId: 'dr-1', actor: null })).toBeNull();
    err.mockRestore();
  });
});

const savedReturns = () => fakeSb({
  delivery_returns: [
    { id: 'dr-old', company_id: 2, status: 'RECEIVED', return_date: '2026-12-01', created_at: '2026-12-01T10:00:00+08:00' },
    { id: 'dr-due', company_id: 2, status: 'RECEIVED', return_date: '2026-12-17', created_at: '2026-12-17T21:30:00+08:00' },
    { id: 'dr-young', company_id: 2, status: 'RECEIVED', return_date: '2026-12-18', created_at: '2026-12-18T09:00:00+08:00' },
    { id: 'dr-cancelled', company_id: 2, status: 'CANCELLED', return_date: '2026-12-16', created_at: '2026-12-16T09:00:00+08:00' },
    { id: 'dr-other-company', company_id: 1, status: 'RECEIVED', return_date: '2026-12-16', created_at: '2026-12-16T09:00:00+08:00' },
    { id: 'dr-past-look-back', company_id: 2, status: 'RECEIVED', return_date: '2026-10-17', created_at: '2026-10-17T10:00:00+08:00' },
  ],
});

describe('returnCreditWindow', () => {
  it('makes a return due on the third day after it is saved, looking back 60 days past that', () => {
    expect(RETURN_CREDIT_WAIT_DAYS).toBe(3);
    expect(returnCreditWindow('2026-12-20')).toEqual({ fromDay: '2026-10-18', throughDay: '2026-12-17' });
  });
});

describe('dueReturnsForCredit', () => {
  it('picks the live returns of a company with the flow on saved 3 or more days ago, oldest first', async () => {
    companiesWithFlowOn.mockResolvedValue([{ companyId: 2, fromDate: '2026-12-15' }]);
    expect(await dueReturnsForCredit(savedReturns(), '2026-12-20')).toEqual({
      companies: 1, due: [{ companyId: 2, returnId: 'dr-old' }, { companyId: 2, returnId: 'dr-due' }], failed: 0,
    });
  });

  it('picks nothing while no company has the flow on', async () => {
    companiesWithFlowOn.mockResolvedValue([]);
    expect(await dueReturnsForCredit(savedReturns(), '2026-12-20')).toEqual({ companies: 0, due: [], failed: 0 });
  });
});

describe('sweepReturnCredits', () => {
  it('credits a due return and leaves one dated before the start day to Finance', async () => {
    companiesWithFlowOn.mockResolvedValue([{ companyId: 2, fromDate: '2026-12-15' }]);
    loadReturnCredit.mockResolvedValue(credit([line({})]));
    sisOwing.mockResolvedValue(owing(30000));
    expect(await sweepReturnCredits(savedReturns(), '2026-12-20')).toEqual({ companies: 1, returns: 2, credited: ['2990-CN-2612-001'], failed: 0 });
    expect(loadReturnCredit).toHaveBeenCalledTimes(1);
    expect(loadReturnCredit.mock.calls[0]?.[2]).toBe('dr-due');
  });

  it('does not raise a cancelled note again, and counts it as neither credited nor failed', async () => {
    companiesWithFlowOn.mockResolvedValue([{ companyId: 2, fromDate: '2026-12-15' }]);
    loadReturnCredit.mockResolvedValue(credit([line({})], 'RECEIVED', [{ id: 'cn-0', note_number: '2990-CN-2612-000' }]));
    expect(await sweepReturnCredits(savedReturns(), '2026-12-20')).toEqual({ companies: 1, returns: 2, credited: [], failed: 0 });
    expect(insertCreditNote).not.toHaveBeenCalled();
  });

  it('counts a return whose note could not be raised and goes on to the next', async () => {
    loadDeliveryInvoiceFlow.mockResolvedValue({ ok: true, settings: { enabled: true, fromDate: '2026-11-01' } });
    companiesWithFlowOn.mockResolvedValue([{ companyId: 2, fromDate: '2026-11-01' }]);
    loadReturnCredit.mockResolvedValueOnce({ ok: false, reason: 'db down' }).mockResolvedValueOnce(credit([line({})]));
    sisOwing.mockResolvedValue(owing(30000));
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const out = await sweepReturnCredits(savedReturns(), '2026-12-20');
    err.mockRestore();
    expect(out).toEqual({ companies: 1, returns: 2, credited: ['2990-CN-2612-001'], failed: 1 });
  });
});
