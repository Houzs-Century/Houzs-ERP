import { describe, expect, test } from 'vitest';
import { withDoStatusAudit } from './do-status-audit';
import { auditRowCreate, auditRowWrite, rowChanges } from './row-write-audit';
import { appendDoPodPhotos } from './do-pod-photos';
import { bindAuditSession, auditSessionOf } from '../../services/audit-session';

type Row = Record<string, unknown>;

function fakeSb(tables: Record<string, Row[]>) {
  const inserts: Array<{ table: string; row: Row }> = [];
  const filters: Array<{ table: string; col: string; val: unknown }> = [];
  const from = (table: string) => {
    const eqs: Array<[string, unknown]> = [];
    let patch: Row | null = null;
    const pick = () => (table in tables ? tables[table] : []).filter((r) => eqs.every(([k, v]) => (Array.isArray(v) ? (v as unknown[]).includes(r[k]) : r[k] === v)));
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (col: string, val: unknown) => { eqs.push([col, val]); filters.push({ table, col, val }); return q; },
      in: (col: string, vals: unknown[]) => { eqs.push([col, vals]); filters.push({ table, col, val: vals }); return q; },
      is: () => q,
      maybeSingle: async () => { const r = pick().at(0); return { data: r ? { ...r } : null, error: null }; },
      update: (p: Row) => { patch = p; return q; },
      insert: async (row: Row) => { inserts.push({ table, row }); return { error: null }; },
      then: (resolve: (v: unknown) => void) => {
        if (patch) for (const r of pick()) Object.assign(r, patch);
        resolve({ data: null, error: null });
      },
    };
    return q;
  };
  return { sb: { from, rpc: async () => ({ data: true, error: null }) }, inserts, filters };
}

function ctx(sb: unknown, vars: Row, id = 'do-1') {
  const m = new Map<string, unknown>([['supabase', sb], ['companyId', 1], ...Object.entries(vars)]);
  return { get: (k: string) => m.get(k), req: { param: (k: string) => (k === 'id' || k === 'receiptId' ? id : undefined) } };
}

const DO = () => ({ id: 'do-1', company_id: 1, do_number: 'HC-DO-2612-001', status: 'DISPATCHED', driver_name: 'Ali', pod_r2_key: null, pod_photo_keys: [] });

describe('delivery order status: every door that moves it writes one history row', () => {
  test('Mark Delivered (office, right-click): actor, status from -> to, POD count', async () => {
    const row = DO();
    const { sb, inserts } = fakeSb({ delivery_orders: [row] });
    const c = ctx(sb, { houzsUser: { id: 12, name: 'Siti' } });
    const res = await withDoStatusAudit(c, async () => {
      Object.assign(row, { status: 'DELIVERED', pod_photo_keys: ['a.jpg', 'b.jpg'] });
      return new Response(null, { status: 200 });
    });
    expect(res?.status).toBe(200);
    const logs = inserts.filter((i) => i.table === 'entity_audit_log');
    expect(logs).toHaveLength(1);
    expect(logs[0].row).toMatchObject({
      entity_type: 'DELIVERY_ORDER', entity_id: 'do-1', entity_doc_no: 'HC-DO-2612-001', action: 'UPDATE',
      actor_name_snapshot: 'Siti', company_id: 1, status_snapshot: 'DELIVERED', source: 'web',
      field_changes: [{ field: 'status', from: 'DISPATCHED', to: 'DELIVERED' }, { field: 'podPhotoCount', from: 0, to: 2 }],
    });
  });

  test('a public QR scan names the scan (paper, IP) and the driver on the DO', async () => {
    const row = DO();
    const { sb, inserts } = fakeSb({ delivery_orders: [row] });
    const c = ctx(sb, { houzsUser: undefined, auditActor: { name: 'QR scan, no login (paper ...a1b2c3, IP 1.2.3.4)' }, auditSource: 'qr-scan' });
    await withDoStatusAudit(c, async () => { row.status = 'DELIVERED'; return new Response(null, { status: 200 }); });
    const log = inserts.find((i) => i.table === 'entity_audit_log')!.row;
    expect(log).toMatchObject({ actor_name_snapshot: 'QR scan, no login (paper ...a1b2c3, IP 1.2.3.4)', source: 'qr-scan', note: 'Driver on the delivery order: Ali' });
  });

  test('during a login-as session the row names the account and the real operator', async () => {
    const row = DO();
    const { sb, inserts } = fakeSb({ delivery_orders: [row] });
    bindAuditSession(sb, auditSessionOf({ impersonator: { id: 1, email: 'owner@houzs.com', name: 'Owner Lim' } }));
    const c = ctx(sb, { houzsUser: { id: 12, name: 'Siti' } });
    await withDoStatusAudit(c, async () => { row.status = 'DELIVERED'; return new Response(null, { status: 200 }); });
    expect(inserts.find((i) => i.table === 'entity_audit_log')!.row).toMatchObject({
      actor_name_snapshot: 'Siti [login-as by Owner Lim]', impersonator_name: 'Owner Lim', actor_user_id: 1,
    });
  });

  test('a refused write, or a write that moved nothing, writes no row', async () => {
    const row = DO();
    const { sb, inserts } = fakeSb({ delivery_orders: [row] });
    const c = ctx(sb, { houzsUser: { id: 12, name: 'Siti' } });
    await withDoStatusAudit(c, async () => new Response(null, { status: 409 }));
    await withDoStatusAudit(c, async () => new Response(null, { status: 200 }));
    expect(inserts.filter((i) => i.table === 'entity_audit_log')).toHaveLength(0);
  });

  test('the reads stay inside the caller company', async () => {
    const { sb, filters } = fakeSb({ delivery_orders: [DO()] });
    await withDoStatusAudit(ctx(sb, {}), async () => new Response(null, { status: 200 }));
    expect(filters.filter((f) => f.table === 'delivery_orders' && f.col === 'company_id').every((f) => f.val === 1)).toBe(true);
    expect(filters.some((f) => f.table === 'delivery_orders' && f.col === 'company_id')).toBe(true);
  });
});

describe('POD photos added after delivery write one history row', () => {
  test('count from -> to, the uploader as actor', async () => {
    const row = { ...DO(), status: 'DELIVERED', pod_photo_keys: ['a.jpg'] };
    const { sb, inserts } = fakeSb({ delivery_orders: [row] });
    const r = await appendDoPodPhotos(sb, ctx(sb, { houzsUser: { id: 12, name: 'Siti' } }), 'do-1', 1, ['b.jpg', 'c.jpg']);
    expect(r).toMatchObject({ ok: true, found: true, added: 2 });
    expect(inserts.find((i) => i.table === 'entity_audit_log')!.row).toMatchObject({
      entity_type: 'DELIVERY_ORDER', actor_name_snapshot: 'Siti', source: 'pod-photos',
      field_changes: [{ field: 'podPhotoCount', from: 1, to: 3 }],
    });
  });
});

describe('money in: a debtor receipt write records the changed fields only', () => {
  const SPEC = { table: 'acc_debtor_receipts', entityType: 'DEBTOR_RECEIPT', docNoColumn: 'receipt_number', ignore: [] } as const;

  test('rowChanges keeps changed fields, old -> new, and skips bookkeeping columns', () => {
    expect(rowChanges({ status: 'DRAFT', total_sen: 100, updated_at: 'x' }, { status: 'POSTED', total_sen: 100, updated_at: 'y' }, []))
      .toEqual([{ field: 'status', from: 'DRAFT', to: 'POSTED' }]);
  });

  test('approve: one APPROVE row with the approver and what moved', async () => {
    const rec = { id: 'r-1', company_id: 1, receipt_number: 'ODR-2612-001', status: 'DRAFT', approved_by: null, total_sen: 5000 };
    const { sb, inserts } = fakeSb({ acc_debtor_receipts: [rec] });
    const handler = auditRowWrite(SPEC, 'receiptId', 'APPROVE', async () => {
      Object.assign(rec, { status: 'POSTED', approved_by: '12' });
      return new Response('{}', { status: 200 });
    });
    await handler(ctx(sb, { houzsUser: { id: 12, name: 'Finance Ana' } }, 'r-1'));
    expect(inserts.find((i) => i.table === 'entity_audit_log')!.row).toMatchObject({
      entity_type: 'DEBTOR_RECEIPT', entity_doc_no: 'ODR-2612-001', action: 'APPROVE', actor_name_snapshot: 'Finance Ana',
      field_changes: [{ field: 'status', from: 'DRAFT', to: 'POSTED' }, { field: 'approved_by', from: null, to: '12' }],
    });
  });

  test('create: one CREATE row from the id the handler answered', async () => {
    const rows: Row[] = [];
    const { sb, inserts } = fakeSb({ acc_debtor_receipts: rows });
    const handler = auditRowCreate(SPEC, 'receipt', async () => {
      rows.push({ id: 'r-2', company_id: 1, receipt_number: 'ODR-2612-002', status: 'DRAFT', total_sen: 700 });
      return new Response(JSON.stringify({ ok: true, receipt: { id: 'r-2' } }), { status: 201 });
    });
    await handler(ctx(sb, { houzsUser: { id: 12, name: 'Finance Ana' } }, 'debtor-9'));
    expect(inserts.find((i) => i.table === 'entity_audit_log')!.row).toMatchObject({ action: 'CREATE', entity_id: 'r-2', entity_doc_no: 'ODR-2612-002' });
  });
});
