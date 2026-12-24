import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { d1Compat } from '../src/db/d1-compat';
import { actionsEnabled, claimPendingAction, createPendingAction, finishPendingAction, listAwaitingApproval, markAwaitingApproval, recentTwin, setActionsEnabled, storedConfirmation, takeAwaitingApproval } from '../src/services/mcp-store';
import { rateLimitRefusal, TOO_MANY_PER_MINUTE, RATE_PER_MINUTE } from '../src/services/mcp-ratelimit';
import type { Env } from '../src/types';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* The AI Connector's confirm-first actions on real Postgres: the migration, the
 * "Allow AI actions" switch (default OFF) and the pending-action lifecycle —
 * single use, same token and person only, dead after expiry, and two confirms
 * racing on two connections get ONE claim. SKIPPED without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const SCHEMA = 'mcp_pending_actions_pg';
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

/* Located by suffix (renumbered at merge); public.* pointed at the throwaway schema. */
async function applyMigration(sql: Sql): Promise<void> {
  for (const suffix of ['_mcp_pending_actions.sql', '_mcp_rate_counters.sql', '_mcp_bulk_row_results.sql']) {
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
    if (files.length !== 1) throw new Error(`expected one *${suffix}, found ${files.join(', ')}`);
    const body = (await readFile(join(migrationsDir, files[0]!), 'utf8')).replace(/public\./g, `${SCHEMA}.`);
    const stmts = splitSqlStatements(body) as string[];
    await sql.begin(async (tx) => { for (const s of stmts) await tx.unsafe(s); });
  }
}

let admin: Sql;
const clients: Sql[] = [];
function db(): Env['DB'] {
  const c = postgres(url, { max: 1, prepare: false, onnotice: () => {}, connection: { search_path: SCHEMA } });
  clients.push(c);
  return d1Compat(() => c) as unknown as Env['DB'];
}

describePg('AI Connector pending actions on Postgres', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    admin = postgres(url, { max: 1, onnotice: () => {}, connection: { search_path: SCHEMA } });
    await admin.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await admin.unsafe(`CREATE SCHEMA ${SCHEMA}`);
    await applyMigration(admin);
    await admin.unsafe(`CREATE TABLE app_settings (key text PRIMARY KEY, value text NOT NULL, updated_at text)`);
  });

  afterAll(async () => {
    if (admin) await admin.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await Promise.all([admin, ...clients].filter(Boolean).map((c) => c.end()));
  });

  beforeEach(async () => {
    await admin.unsafe(`DELETE FROM mcp_pending_actions`);
    await admin.unsafe(`DELETE FROM app_settings`);
    await admin.unsafe(`DELETE FROM mcp_rate_counters`);
  });

  test('the migration applies a second time cleanly', async () => {
    await expect(applyMigration(admin)).resolves.toBeUndefined();
  });

  test('the switch is OFF until an admin turns it on, and turns off again', async () => {
    const d = db();
    expect(await actionsEnabled(d)).toBe(false);
    await setActionsEnabled(d, true);
    expect(await actionsEnabled(d)).toBe(true);
    await setActionsEnabled(d, false);
    expect(await actionsEnabled(d)).toBe(false);
  });

  test('a pending action is claimed once, only by its own token and person', async () => {
    const d = db();
    const id = await createPendingAction(d, { tokenId: 'tok_a', userId: 7, kind: 'email', payload: { company: null, body: { subject: 'Hi' } }, summary: 'email to x', ttlMs: 600_000 });
    expect(await claimPendingAction(d, id, 'tok_b', 7, 'confirmed', false)).toBeNull();
    expect(await claimPendingAction(d, id, 'tok_a', 8, 'confirmed', false)).toBeNull();
    const got = await claimPendingAction(d, id, 'tok_a', 7, 'confirmed', false);
    expect(got).toEqual({ id, kind: 'email', payload: { company: null, body: { subject: 'Hi' } }, summary: 'email to x' });
    expect(await claimPendingAction(d, id, 'tok_a', 7, 'confirmed', false)).toBeNull();
    await finishPendingAction(d, id, 'done', 'HTTP 201');
    const [done] = await admin.unsafe(`SELECT outcome, outcome_note FROM mcp_pending_actions WHERE id = '${id}'`);
    expect(done).toMatchObject({ outcome: 'done', outcome_note: 'HTTP 201' });
  });

  test('an expired action cannot be claimed, and a cancelled one cannot be confirmed after', async () => {
    const d = db();
    const old = await createPendingAction(d, { tokenId: 'tok_a', userId: 9, kind: 'meeting', payload: {}, summary: 'm', ttlMs: -1000 });
    expect(await claimPendingAction(d, old, 'tok_a', 9, 'confirmed', false)).toBeNull();
    const id = await createPendingAction(d, { tokenId: 'tok_a', userId: 9, kind: 'meeting', payload: {}, summary: 'm', ttlMs: 600_000 });
    expect(await claimPendingAction(d, id, 'tok_a', 9, 'cancelled', true)).not.toBeNull();
    expect(await claimPendingAction(d, id, 'tok_a', 9, 'confirmed', false)).toBeNull();
  });

  test('a repeated confirm reads its own stored answer; another connection or person reads nothing', async () => {
    const d = db();
    const id = await createPendingAction(d, { tokenId: 'tok_a', userId: 7, kind: 'route', payload: {}, summary: 's', ttlMs: 600_000 });
    expect(await storedConfirmation(d, id, 'tok_a', 7)).toMatchObject({ outcome: '', usedAt: '' });
    await claimPendingAction(d, id, 'tok_a', 7, 'confirmed', false);
    await finishPendingAction(d, id, 'done', 'HTTP 201');
    const mine = await storedConfirmation(d, id, 'tok_a', 7);
    expect(mine).toMatchObject({ outcome: 'done', note: 'HTTP 201' });
    expect(Number.isNaN(Date.parse(mine!.usedAt))).toBe(false);
    expect(await storedConfirmation(d, id, 'tok_b', 7)).toBeNull();
    expect(await storedConfirmation(d, id, 'tok_a', 8)).toBeNull();
  });

  test('the same new record sent again within the hour is found; a refused, different or other person one is not', async () => {
    const d = db();
    const payload = { method: 'POST', path: '/api/assr', company: 'HOUZS', body: { complaint_issue: 'ZZTEST' } };
    const send = async (userId: number, outcome: 'done' | 'failed', note: string, p: Record<string, unknown> = payload) => {
      const id = await createPendingAction(d, { tokenId: 'tok_a', userId, kind: 'route', payload: p, summary: 's', ttlMs: 600_000 });
      await claimPendingAction(d, id, 'tok_a', userId, 'confirmed', false);
      await finishPendingAction(d, id, outcome, note);
    };
    await send(8, 'done', 'HTTP 201');
    await send(7, 'failed', 'HTTP 409');
    await send(7, 'done', 'HTTP 201', { ...payload, body: { complaint_issue: 'other' } });
    expect(await recentTwin(d, 7, payload, Date.now())).toEqual({ state: 'none' });
    await send(7, 'failed', 'HTTP 500');
    expect(await recentTwin(d, 7, payload, Date.now())).toMatchObject({ state: 'sent', at: expect.stringMatching(/^20/) });
    expect(await recentTwin(d, 7, { ...payload, company: '2990' }, Date.now())).toEqual({ state: 'none' });
    expect(await recentTwin(d, 7, payload, Date.now() + 2 * 60 * 60 * 1000)).toEqual({ state: 'none' });
  });

  test('a high-risk record is still found after the approval list rewrote its stored keys, whatever order the AI sends them in', async () => {
    const d = db();
    const body = { zz_long_key: 1, id: 2, items: [{ qty: 1, item_code: 'ZZ' }] };
    const id = await createPendingAction(d, { tokenId: 'tok_a', userId: 7, kind: 'route', payload: { method: 'POST', path: '/api/scm/zz', company: null, body }, summary: 's', ttlMs: 600_000 });
    expect(await markAwaitingApproval(d, id, 'tok_a', 7)).toBe(true);
    await takeAwaitingApproval(d, id, 7, 'approved');
    await finishPendingAction(d, id, 'done', 'HTTP 201');
    const again = { method: 'POST', path: '/api/scm/zz', company: null, body: { items: [{ item_code: 'ZZ', qty: 1 }], id: 2, zz_long_key: 1 } };
    expect(await recentTwin(d, 7, again, Date.now())).toMatchObject({ state: 'sent' });
  });

  test('two confirms racing on two connections: exactly one wins', async () => {
    const id = await createPendingAction(db(), { tokenId: 'tok_a', userId: 7, kind: 'email', payload: {}, summary: 's', ttlMs: 600_000 });
    const [a, b] = await Promise.all([claimPendingAction(db(), id, 'tok_a', 7, 'confirmed'), claimPendingAction(db(), id, 'tok_a', 7, 'confirmed')]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  test('owner 2026-12-17: a filed high-risk item stays on the list 24 hours from filing; filing again never extends it', async () => {
    const d = db();
    const id = await createPendingAction(d, { tokenId: 'tok_a', userId: 7, kind: 'route', payload: { method: 'PUT', path: '/api/zztest/1', summary: 'ZZTEST' }, summary: 'PUT /api/zztest/1', ttlMs: 600_000 });
    const filedAt = Date.now();
    expect(await markAwaitingApproval(d, id, 'tok_a', 7, filedAt)).toBe(true);
    const [first] = await admin.unsafe(`SELECT expires_at FROM mcp_pending_actions WHERE id = '${id}'`);
    expect(new Date(first!.expires_at as string).getTime()).toBe(filedAt + 24 * 60 * 60 * 1000);
    expect(await markAwaitingApproval(d, id, 'tok_a', 7, filedAt + 60 * 60 * 1000)).toBe(true);
    const [again] = await admin.unsafe(`SELECT expires_at FROM mcp_pending_actions WHERE id = '${id}'`);
    expect(new Date(again!.expires_at as string).getTime()).toBe(filedAt + 24 * 60 * 60 * 1000);
    const [pl] = await admin.unsafe(`SELECT payload_json FROM mcp_pending_actions WHERE id = '${id}'`);
    expect(JSON.parse(String(pl!.payload_json)).summary).toBe('ZZTEST');
    expect(JSON.parse(String(pl!.payload_json)).expiresAt).toBe(filedAt + 24 * 60 * 60 * 1000);
    expect((await listAwaitingApproval(d, 7)).map((i) => i.id)).toContain(id);
  });

  test('owner decision B 2026-12-14: a high-risk item waits on the ERP list; a chat confirm cannot take it; only its owner approves it, once', async () => {
    const d = db();
    const id = await createPendingAction(d, { tokenId: 'tok_a', userId: 7, kind: 'route', payload: { method: 'DELETE', path: '/api/assr/42/items/5', summary: 'delete item 5' }, summary: 'DELETE /api/assr/42/items/5', ttlMs: 600_000 });
    expect(await markAwaitingApproval(d, id, 'tok_a', 7)).toBe(true);
    expect(await claimPendingAction(d, id, 'tok_a', 7, 'confirmed', false)).toBeNull();
    expect((await listAwaitingApproval(d, 7)).map((i) => [i.id, i.summary])).toEqual([[id, 'delete item 5']]);
    expect(await listAwaitingApproval(d, 8)).toEqual([]);
    expect(await takeAwaitingApproval(d, id, 8, 'approved')).toBeNull();
    const [a, b] = await Promise.all([takeAwaitingApproval(db(), id, 7, 'approved'), takeAwaitingApproval(db(), id, 7, 'approved')]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(await listAwaitingApproval(d, 7)).toEqual([]);
    const old = await createPendingAction(d, { tokenId: 'tok_a', userId: 7, kind: 'route', payload: {}, summary: 's', ttlMs: 600_000 });
    await markAwaitingApproval(d, old, 'tok_a', 7);
    await admin.unsafe(`UPDATE mcp_pending_actions SET expires_at = now() - interval '1 minute' WHERE id = '${old}'`);
    expect(await takeAwaitingApproval(d, old, 7, 'approved')).toBeNull();
    expect(await listAwaitingApproval(d, 7)).toEqual([]);
  });

  test('security 7: the rate counter is atomic across connections and counts this call', async () => {
    const now = Date.now();
    const pool = Array.from({ length: 6 }, () => db());
    const answers = await Promise.all(Array.from({ length: RATE_PER_MINUTE + 4 }, (_, i) => rateLimitRefusal(pool[i % pool.length]!, 'u:77', now, 1)));
    expect(answers.filter((x) => x === null)).toHaveLength(RATE_PER_MINUTE);
    expect(answers.filter((x) => x === TOO_MANY_PER_MINUTE)).toHaveLength(4);
  });
});
