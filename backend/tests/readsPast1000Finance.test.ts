import { describe, expect, it } from 'vitest';
import { runControlCheck } from '../src/acc/control-check';
import { systemTakings } from '../src/acc/daily-close';
import { unbookedPayments } from '../src/acc/payments';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { pendingReservations } from '../src/scm/lib/pv-reservations';
import { classifyPiBackfill } from '../src/scm/routes/accounting-pi-backfill';
import { readFinanceTodoFacts } from '../src/scm/routes/accounting-todo';

const CO = 1;
const N = 1_300;
const pad = (n: number) => String(n).padStart(6, '0');
const many = (n: number, make: (i: number) => Row): Row[] => Array.from({ length: n }, (_, i) => ({ id: pad(i), company_id: CO, ...make(i) }));
const capped = (tables: Record<string, Row[]>) => fakeSb(tables, {}, [], [], 1_000);

describe('money reads behind a server that answers at most 1,000 rows', () => {
  it('the daily close counts every payment of the day', async () => {
    const pay = () => ({ method: 'cash', merchant_provider: null, amount_sen: 100, paid_at: '2026-12-31' });
    const r = await systemTakings(capped({ mfg_sales_order_payments: many(N, pay), sales_invoice_payments: many(N, pay) }), CO, '2026-12-31');
    expect(r.ok && r.buckets.get('cash')).toBe(2 * N * 100);
  });

  it('the Purchase Invoice posting run sees every journal, so it never posts one twice', async () => {
    const r = await classifyPiBackfill(capped({
      purchase_invoices: many(N, (i) => ({ invoice_number: `PI-${pad(i)}`, status: 'POSTED', total_sen: 100, migrated_no_stock: false })),
      journal_entries: many(N, (i) => ({ source_type: 'PI', source_doc_no: `PI-${pad(i)}`, reversed: false, entry_date: '2026-12-01' })),
      journal_entry_lines: many(N, (i) => ({ journal_entry_id: pad(i), account_code: '330-0000', debit_sen: i % 2 === 0 ? 100 : 0 })),
    }), CO);
    if (!r.ok) throw new Error(r.reason);
    expect(r.items).toHaveLength(N);
    expect(r.items.filter((i) => i.kind === 'missing')).toEqual([]);
    expect(r.items.filter((i) => i.kind === 'reshape')).toHaveLength(N / 2);
  });

  it('the control check finds no false difference when both sides pass 1,000', async () => {
    const r = await runControlCheck(capped({
      sales_invoices: many(N, (i) => ({ invoice_number: `SI-${pad(i)}`, total_sen: 100, status: 'SENT', migrated_no_stock: false, debtor_name: 'TEST', invoice_date: '2026-12-01' })),
      journal_entries: many(N, (i) => ({ id: pad(N - i), je_no: `JE-${pad(i)}`, source_type: 'SI', source_doc_no: `SI-${pad(i)}`, posted: true, reversed: false, total_debit_sen: 100 })).reverse(),
    }), CO);
    expect(r.checks.find((c) => c.role === 'AR')).toMatchObject({ driftDocs: [] });
  });

  it('a supplier bill counts what every unposted voucher already holds', async () => {
    const r = await pendingReservations(capped({
      payment_vouchers: many(N, (i) => ({ pv_number: `PV-${pad(i)}`, status: 'DRAFT', supplier_id: 's-1' })),
      pv_allocations: many(N, (i) => ({ pv_id: pad(i), pi_id: 'pi-1', ap_invoice_id: null, amount_sen: 10, from_advance: false })),
    }), CO);
    if (!r.ok) throw new Error(r.reason);
    expect(r.value.byPi['pi-1']).toBe(N * 10);
    expect(r.value.holders['pi-1']).toHaveLength(N);
  });

  it('a failed page refuses the answer instead of giving a smaller one', async () => {
    const broken = { from: () => { const q: Record<string, unknown> = {}; for (const m of ['select', 'eq', 'gte', 'lte', 'order']) q[m] = () => q;
      q.range = (from: number) => Promise.resolve(from === 0
        ? { data: Array.from({ length: 1_000 }, () => ({ method: 'cash', merchant_provider: null, amount_sen: 100 })), error: null }
        : { data: null, error: { message: 'timeout' } });
      return q; } };
    expect(await systemTakings(broken, CO, '2026-12-31')).toEqual({ ok: false, reason: 'so payments: timeout' });
  });

  it('every customer payment with no journal is listed', async () => {
    const r = await unbookedPayments(capped({
      journal_entries: [{ id: 'j-1', company_id: CO, source_type: 'SOPAY', source_doc_no: 'older', entry_date: '2026-01-01', posted: true, reversed: false }],
      mfg_sales_order_payments: many(N, () => ({ so_doc_no: 'SO-1', paid_at: '2026-12-01', amount_sen: 100, method: 'cash' })),
      sales_invoice_payments: [],
      acc_company_settings: [{ id: 's-1', company_id: CO, books_start_date: '2026-01-01' }],
    }), CO);
    if (!r.ok) throw new Error(r.reason);
    expect(r.rows).toHaveLength(N);
    expect(r.totalSen).toBe(N * 100);
  });

  it('what was done today is asked for from the start of today, not from a page number', async () => {
    const facts = await readFinanceTodoFacts(capped({
      payment_vouchers: [
        { id: 'v-1', company_id: CO, pv_number: 'PV-OLD', payee_name: 'OLD', posted_at: '2026-12-30T04:00:00Z' },
        { id: 'v-2', company_id: CO, pv_number: 'PV-NEW', payee_name: 'NEW', posted_at: '2026-12-31T04:00:00Z' },
      ],
      acc_payment_requests: many(3, (i) => ({ status: 'VOUCHERED', decided_at: i === 0 ? '2026-12-31T04:00:00Z' : '2026-12-01T04:00:00Z' })),
      acc_official_receipts: many(3, (i) => ({ status: 'FORMAL', issued_at: i === 0 ? '2026-12-31T04:00:00Z' : '2026-12-01T04:00:00Z' })),
    }), CO, '2026-12-31', 'page');
    expect(facts.problems.filter((p) => p.startsWith('what was done today'))).toEqual([]);
    expect(facts.done.map((d) => d.text).sort()).toEqual(['1 official receipt went formal', 'Made 1 payment request into vouchers', 'Posted NEW']);
  });
});
