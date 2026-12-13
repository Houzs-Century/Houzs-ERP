import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import billingSrc from './pc-receive-billing.ts?raw';
import soldSrc from './consignment-sold.ts?raw';
import piSrc from './purchase-invoices.ts?raw';

vi.mock('../lib/autocount-writeback-flag', async (orig) => ({
  ...(await orig<typeof import('../lib/autocount-writeback-flag')>()),
  isWritebackEnabled: async () => true,
}));

const { enqueueConsignmentPiToAutoCount, CONSIGNMENT_PI_NO_GRN } = await import('./pc-receive-billing');

function fakeSb() {
  const rows: Array<{ table: string; row: Record<string, unknown> }> = [];
  const sb = {
    from: (table: string) => ({
      insert: async (row: Record<string, unknown>) => {
        rows.push({ table, row });
        return { error: null };
      },
    }),
  } as unknown as SupabaseClient;
  return { sb, rows };
}

const between = (text: string, from: string, to: string) => {
  const a = text.indexOf(from);
  const b = a < 0 ? -1 : text.indexOf(to, a + 1);
  return b > a ? text.slice(a, b) : '';
};

describe('a consignment Purchase Invoice goes on the AutoCount outbox like a normal one', () => {
  it('writes one autocount_outbox row: a PI, the same gr_to_pi op a PI with no GRN gets', async () => {
    const { sb, rows } = fakeSb();
    const ok = await enqueueConsignmentPiToAutoCount(sb, { companyId: 2990, docNo: '2990-PI-2612-004', docId: 'pi-1', createdBy: 7 });
    expect(ok).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.table).toBe('autocount_outbox');
    expect(rows[0]?.row).toMatchObject({
      company_id: 2990, op: 'gr_to_pi', doc_type: 'PI', doc_no: '2990-PI-2612-004', doc_id: 'pi-1', created_by: 7, status: 'skipped',
    });
    expect(String(rows[0]?.row.last_error)).toContain(CONSIGNMENT_PI_NO_GRN);
  });

  it('a normal PI with no GRN uses the same call, so both share one outbox row shape and health view', () => {
    expect(piSrc).toContain('recordParentlessCreate(sb, { ...acBase');
    expect(billingSrc).toContain("recordParentlessCreate(sb, { companyId: pi.companyId, docType: 'PI'");
  });

  it('both consignment create paths enqueue after the invoice is written', () => {
    const fromReceive = between(billingSrc, 'export async function createPiFromPcReceiveItemsHandler', 'export const CONSIGNMENT_PI_NO_GRN');
    const fromSold = between(soldSrc, 'export async function createPiFromConsignmentSoldHandler', 'return c.json({ id: h.id');
    for (const body of [fromReceive, fromSold]) {
      expect(body).toContain('enqueueConsignmentPiToAutoCount(sb, { companyId: co.companyId, docNo: h.invoice_number, docId: h.id');
      expect(body.indexOf('recordPiCreate')).toBeLessThan(body.indexOf('enqueueConsignmentPiToAutoCount'));
    }
  });
});
