import { describe, expect, test } from 'vitest';
import { historyEntry, malaysiaTime, runChangeHistory, type ChangeHistoryDeps } from './mcp-change-history';
import type { DocRead } from './mcp-get-document';
import { moneyKeyHidden } from './mcp-access';

const SEARCH = { hits: [{ type: 'delivery_order', id: 'do-uuid-1', title: 'HC-DO-2612-001', subtitle: 'Tan' }] };
const ENTRY = {
  created_at: '2026-12-13T02:05:00Z',
  action: 'UPDATE',
  actor_name_snapshot: 'Siti [login-as by Owner Lim]',
  impersonator_name: 'Owner Lim',
  acting_staff_name: null,
  field_changes: [{ field: 'status', from: 'DISPATCHED', to: 'DELIVERED' }],
  status_snapshot: 'DELIVERED',
  source: 'web',
  note: null,
};

function deps(answers: Record<string, DocRead>): ChangeHistoryDeps & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    read: async (path) => {
      asked.push(path);
      return answers[path] ?? { ok: false, status: 404, message: 'not found', note: '' };
    },
    fieldHidden: (f) => /salary|cost/.test(f),
  };
}

const ok = (value: unknown): DocRead => ({ ok: true, status: 200, value });

describe('change_history (AI connector)', () => {
  test('a pay or cost field the person may not see keeps its name but not its values (owner security review 2026-12-14)', () => {
    const e = historyEntry({ ...ENTRY, field_changes: [{ field: 'basic_salary', from: 3000, to: 3500 }, { field: 'status', from: 'A', to: 'B' }] }, (f) => moneyKeyHidden(f, { finance: false, productCost: false, pay: false, priceRules: false }));
    expect(e.changes).toEqual([{ field: 'basic_salary', hidden: 'not shown to your role' }, { field: 'status', from: 'A', to: 'B' }]);
    expect(JSON.stringify(e)).not.toContain('3500');
  });

  test('Malaysia time is UTC+8', () => {
    expect(malaysiaTime('2026-12-13T02:05:00Z')).toBe('2026-12-13 10:05 MYT');
    expect(malaysiaTime('nonsense')).toBe('');
  });

  test('an entry says when, who, who really, and what changed', () => {
    expect(historyEntry(ENTRY, () => false)).toEqual({
      when: '2026-12-13 10:05 MYT',
      who: 'Siti [login-as by Owner Lim]',
      action: 'UPDATE',
      reallyBy: 'Owner Lim (logged in as this user)',
      changes: [{ field: 'status', from: 'DISPATCHED', to: 'DELIVERED' }],
      statusAfter: 'DELIVERED',
      source: 'web',
    });
  });

  test('by number: opens the document as the person, then reads its history', async () => {
    const d = deps({
      '/api/search': ok(SEARCH),
      '/api/scm/delivery-orders-mfg/do-uuid-1': ok({ deliveryOrder: { do_number: 'HC-DO-2612-001' } }),
      '/api/scm/entity-audit-log/DELIVERY_ORDER/do-uuid-1': ok({ entries: [ENTRY] }),
    });
    const r = await runChangeHistory(d, 'HC-DO-2612-001', undefined);
    expect(r.isError).toBe(false);
    expect(d.asked).toEqual(['/api/search', '/api/scm/delivery-orders-mfg/do-uuid-1', '/api/scm/entity-audit-log/DELIVERY_ORDER/do-uuid-1']);
    const body = JSON.parse(r.text);
    expect(body.count).toBe(1);
    expect(body.entries[0].who).toBe('Siti [login-as by Owner Lim]');
    expect(body.document).toContain('HC-DO-2612-001');
    expect(body.document).not.toContain('do-uuid-1');
  });

  test('a delivery order opened by its id is still titled by its DO number (owner 2026-12-14)', async () => {
    const d = deps({
      '/api/scm/delivery-orders-mfg/do-uuid-1': ok({ deliveryOrder: { do_number: 'HC-DO-2612-265' } }),
      '/api/scm/entity-audit-log/DELIVERY_ORDER/do-uuid-1': ok({ entries: [ENTRY] }),
    });
    const body = JSON.parse((await runChangeHistory(d, 'delivery_order:do-uuid-1', undefined)).text);
    expect(body.document).toContain('HC-DO-2612-265');
    expect(body.document).not.toContain('do-uuid-1');
  });

  test('no permission to the document: refused, and the history is never read', async () => {
    const d = deps({
      '/api/search': ok(SEARCH),
      '/api/scm/delivery-orders-mfg/do-uuid-1': { ok: false, status: 403, message: 'forbidden', note: '' },
      '/api/scm/entity-audit-log/DELIVERY_ORDER/do-uuid-1': ok({ entries: [ENTRY] }),
    });
    const r = await runChangeHistory(d, 'HC-DO-2612-001', undefined);
    expect(r.isError).toBe(true);
    expect(r.status).toBe(403);
    expect(d.asked).not.toContain('/api/scm/entity-audit-log/DELIVERY_ORDER/do-uuid-1');
  });

  test('a sales order reads its own audit log', async () => {
    const d = deps({
      '/api/scm/mfg-sales-orders/HC-SO-2611-011': ok({ salesOrder: {} }),
      '/api/scm/mfg-sales-orders/HC-SO-2611-011/audit-log': ok({ entries: [ENTRY, ENTRY] }),
    });
    const r = await runChangeHistory(d, 'sales_order:HC-SO-2611-011', 1);
    const body = JSON.parse(r.text);
    expect(body.count).toBe(1);
    expect(body.more).toMatch(/First 1 of 2/);
  });

  test('a type with no history kept is said plainly', async () => {
    const d = deps({ '/api/search': ok({ hits: [{ type: 'supplier', id: 's-1', title: 'ACME' }] }) });
    const r = await runChangeHistory(d, 'ACME', undefined);
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/no change history/);
  });
});
