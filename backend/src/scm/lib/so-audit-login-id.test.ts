import { expect, test } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { bindAuditUser } from '../../services/audit-session';
import { recordEntityAudit } from './entity-audit';
import { recordSoAudit } from './so-audit';

const client = () => {
  const rows: Record<string, unknown>[] = [];
  const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null }), insert: async (r: Record<string, unknown>) => { rows.push(r); return { error: null }; } };
  return { sb: { from: () => q } as unknown as SupabaseClient, rows };
};

test('both document histories keep the login id of the person who made the change', async () => {
  const { sb, rows } = client();
  bindAuditUser(sb, { id: 7 });
  await recordSoAudit(sb, { docNo: 'SO-1', action: 'CREATE', actorName: 'Aina' });
  await recordEntityAudit(sb, { entityType: 'DELIVERY_ORDER', entityId: '1', action: 'CREATE', actor: { name: 'Aina' } });
  expect(rows.map((r) => r.actor_user_id)).toEqual([7, 7]);
});

test('a change no person is behind names no login', async () => {
  const { sb, rows } = client();
  await recordSoAudit(sb, { docNo: 'SO-1', action: 'UPDATE_STATUS', actorName: 'system (auto-allocate)' });
  expect(rows[0]).not.toHaveProperty('actor_user_id');
});
