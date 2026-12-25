/* Owner 2026-12-01: 为什么我在to do 这里看没有这张 — a customer refund request waits for its one
 * approval before Finance may make it a voucher (owner 2026-11-27), so the To do reads it apart
 * from the requests Finance turns into vouchers.
 */
import { describe, expect, it } from 'vitest';
import { fakeSb } from '../lib/fake-postgrest';
import { readFinanceTodoFacts } from './accounting-todo';

const CO = 2;
const request = (over: Record<string, unknown>) => ({
  id: 'r1', company_id: CO, request_no: '2990-PRQ-2611-900', payee_name: 'Kian', amount_sen: 35_000, status: 'SUBMITTED',
  created_at: '2026-11-19T01:00:00Z', ap_invoice_id: null, pv_id: null, refund_source_doc_no: null, refund_approved_at: null, ...over,
});

describe('the To do reads payment requests', () => {
  it('a refund waiting for its approval is a refund to approve; once approved it is Finance\'s to voucher', async () => {
    const sb = fakeSb({
      acc_payment_requests: [
        request({}),
        request({ id: 'r2', request_no: '2990-PRQ-2611-901', payee_name: 'Walk-in', amount_sen: 168_300, refund_source_doc_no: '2990-SO-2608-900', created_at: '2026-11-20T03:00:00Z' }),
        request({ id: 'r3', request_no: '2990-PRQ-2611-902', payee_name: 'Mei', amount_sen: 50_000, refund_source_doc_no: '2990-SO-2608-901', refund_approved_at: '2026-11-28T02:00:00Z' }),
        request({ id: 'r4', request_no: '2990-PRQ-2611-903', payee_name: 'Lim', status: 'VOUCHERED', refund_source_doc_no: '2990-SO-2608-902' }),
      ],
      ap_invoices: [],
      payment_vouchers: [],
    });
    const facts = await readFinanceTodoFacts(sb, CO, '2026-12-01', 'jobs');
    expect(facts.requests.map((r) => r.payee).sort()).toEqual(['Kian', 'Mei']);
    expect(facts.refunds).toEqual([
      { requestNo: '2990-PRQ-2611-901', payee: 'Walk-in', amountSen: 168_300, createdOn: '2026-11-20' },
      { requestNo: '2990-PRQ-2611-903', payee: 'Lim', amountSen: 35_000, createdOn: '2026-11-19' },
    ]);
  });
});
