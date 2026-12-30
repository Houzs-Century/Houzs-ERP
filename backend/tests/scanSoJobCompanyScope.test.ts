/* GET /scan-so/jobs/:id polled one scan job by id alone, while the /jobs list
   beside it was company-scoped. A job id from the other company answered with
   that company's salesperson, SO number and photo keys. It now answers 404. */
import { describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

const holder = vi.hoisted(() => ({ sb: null as unknown }));

vi.mock('../src/scm/middleware/auth', () => ({
  supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); },
}));
vi.mock('../src/services/orgScope', () => ({ subtreeUserIds: async (_e: unknown, id: number) => (id === 7 ? [7, 8] : [id]) }));
vi.mock('../src/db/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getSupabaseService: () => holder.sb,
}));

import { fakeSb } from '../src/scm/lib/fake-postgrest';
import { scanSo } from '../src/scm/routes/scan-so';

const CO_A = 1;
const CO_B = 2;

function harness() {
  holder.sb = fakeSb({
    scan_jobs: [
      { id: 'job-a', company_id: CO_A, status: 'done', salesperson: 'Rep A', so_doc_no: 'HC-SO-1', document_type: 'SO', image_keys: [], retry_count: 0, updated_at: new Date().toISOString(), created_at: new Date().toISOString() },
      { id: 'job-b', company_id: CO_B, status: 'done', salesperson: 'Rep B', so_doc_no: '2990-SO-9', document_type: 'SO', image_keys: ['secret/key.jpg'], retry_count: 0, updated_at: new Date().toISOString(), created_at: new Date().toISOString() },
    ],
  });
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('companyId' as never, CO_A as never);
    c.set('allowedCompanyIds' as never, [CO_A] as never);
    c.set('houzsUser' as never, { id: 7, permissions: ['*'], permissions_set: new Set(['*']) } as never);
    c.set('user' as never, { id: 'u-1', user_metadata: { name: 'Rep A' } } as never);
    await next();
  });
  app.route('/scan-so', scanSo as unknown as Hono);
  return app;
}

describe('scan job poll is company-scoped', () => {
  test('company A asking for company B\'s job id gets 404 and no data', async () => {
    const res = await harness().request('/scan-so/jobs/job-b', {}, {});
    expect(res.status).toBe(404);
    const text = await res.text();
    expect(text).not.toContain('2990-SO-9');
    expect(text).not.toContain('Rep B');
  });

  test('its own job still answers', async () => {
    const res = await harness().request('/scan-so/jobs/job-a', {}, {});
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('HC-SO-1');
  });
});

describe('a salesperson reads the scans they or their downline made', () => {
  const job = (id: string, staff: string, user: number) => ({
    id, company_id: CO_A, status: 'done', salesperson: 'ZZTEST Rep', salesperson_id: staff, houzs_user_id: user, so_doc_no: `SO-${id}`,
    document_type: 'SO', image_keys: [], retry_count: 0, updated_at: new Date().toISOString(), created_at: new Date().toISOString(),
  });
  const as = (caller: Record<string, unknown>) => {
    const sb = fakeSb({
      staff: [{ id: 'st-7', user_id: 7 }, { id: 'st-8', user_id: 8 }, { id: 'st-9', user_id: 9 }],
      scan_jobs: [job('own', 'st-7', 7), job('unlinked', 'st-system', 7), job('downline', 'st-8', 8), job('colleague', 'st-9', 9)],
    });
    holder.sb = sb;
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set('supabase' as never, sb as never);
      c.set('companyId' as never, CO_A as never);
      c.set('allowedCompanyIds' as never, [CO_A] as never);
      c.set('houzsUser' as never, { id: 7, permissions: [], permissions_set: new Set(), ...caller } as never);
      c.set('user' as never, { id: 'u-1', user_metadata: { name: 'ZZTEST Rep' } } as never);
      await next();
    });
    app.route('/scan-so', scanSo as unknown as Hono);
    return app;
  };
  const listed = async (caller: Record<string, unknown>, query = '') => {
    const res = await as(caller).request(`/scan-so/jobs${query}`, {}, {});
    const body = (await res.json()) as { data: { jobs: Array<{ id: string }> } };
    return body.data.jobs.map((j) => j.id).sort();
  };
  const REP = { position_name: 'Sales Executive' };
  const OFFICE = { position_name: 'Logistics Admin' };

  test('the list, with and without a name', async () => {
    expect(await listed(REP)).toEqual(['downline', 'own', 'unlinked']);
    expect(await listed(REP, '?salesperson=ZZTEST%20Rep')).toEqual(['downline', 'own', 'unlinked']);
    expect(await listed(OFFICE)).toEqual(['colleague', 'downline', 'own', 'unlinked']);
  });

  test('one scan by id', async () => {
    const status = async (caller: Record<string, unknown>, id: string) => (await as(caller).request(`/scan-so/jobs/${id}`, {}, {})).status;
    expect(await status(REP, 'colleague')).toBe(404);
    expect(await status(REP, 'own')).toBe(200);
    expect(await status(REP, 'downline')).toBe(200);
    expect(await status(OFFICE, 'colleague')).toBe(200);
  });
});
