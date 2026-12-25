import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import { d1Compat } from '../src/db/d1-compat';
import type { AuthUser } from '../src/services/auth';
import { claimPendingAction, createPendingAction, listAwaitingApproval, takeAwaitingApproval, type ModuleSwitches, type PendingAction } from '../src/services/mcp-store';
import { matchRoute } from '../src/services/mcp-route-catalog';
import { confirmRouteAction, ROUTE_ACTION_KIND, WRITE_MODULES, type RouteWriteDeps } from '../src/services/mcp-route-writes';
import { listAiChanges, proposeUndo, recordAiChange, UNDO_TOKEN_ID, UNDO_WINDOW_MS } from '../src/services/mcp-undo';
import type { Env } from '../src/types';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* Undo of an AI change (owner 2026-12-17) on real Postgres: a reversal only, never a delete, within 7 days, by
 * the person who made it or a super admin, gated at the higher of the original's tier and the reverse's own,
 * filed on the approval list and run only by Approve. ZZTEST data, a throwaway schema. SKIPPED without
 * TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const SCHEMA = 'mcp_undo_pg';
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

async function applyMigrations(sql: Sql): Promise<void> {
  for (const suffix of ['_mcp_pending_actions.sql', '_mcp_ai_changes.sql', '_mcp_bulk_row_results.sql']) {
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
    if (files.length !== 1) throw new Error(`expected one *${suffix}, found ${files.join(', ')}`);
    const body = (await readFile(join(migrationsDir, files[0]!), 'utf8')).replace(/public\./g, `${SCHEMA}.`);
    const stmts = splitSqlStatements(body) as string[];
    await sql.begin(async (tx) => { for (const s of stmts) await tx.unsafe(s); });
  }
}

let admin: Sql;
let d: Env['DB'];
let client: Sql;

const PATH = '/api/fleet-maintenance/breakdowns/ZZTEST-1';
const BEFORE_PATH = '/api/fleet-maintenance/breakdowns/ZZTEST-1';
const userOf = (id: number, perms: string[]): AuthUser =>
  ({ id, email: `zztest${id}@houzs.test`, name: `ZZTEST Staff ${id}`, status: 'active', permissions: perms, permissions_set: new Set(perms), page_access: {}, scm_l2_configured: false }) as unknown as AuthUser;
const maker = userOf(9, ['fleet.write']);
const other = userOf(10, ['fleet.write']);
const superAdmin = userOf(11, ['*']);
const ALL_ON: ModuleSwitches = Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }]));

type World = { record: Record<string, unknown>; writes: { path: string; body: unknown }[]; modules: ModuleSwitches };

function depsFor(user: AuthUser, w: World): RouteWriteDeps {
  return {
    user,
    read: async () => ({ ok: true, status: 200, value: { case: { ...w.record } } }),
    switches: async () => ({ master: true, modules: w.modules }),
    createPending: (payload, summary, ttlMs) => createPendingAction(d, { tokenId: 'tok_ai', userId: user.id, kind: ROUTE_ACTION_KIND, payload, summary, ttlMs }),
    finish: async () => undefined,
    write: async (_id, _m, path, body) => {
      w.writes.push({ path, body });
      Object.assign(w.record, body as object);
      return { status: 200, body: { ok: true } };
    },
    audit: async () => undefined,
    now: () => Date.now(),
    approvalsUrl: () => 'https://zztest.invalid',
    recorded: (row, done) => recordAiChange(d, user, row, done),
  };
}

async function aiChange(w: World, body: Record<string, unknown>, tier = 'normal'): Promise<string> {
  const deps = depsFor(maker, w);
  const fingerprint = Object.fromEntries([...Object.keys(body)].filter((k) => w.record[k] !== undefined).map((k) => [k, JSON.stringify(w.record[k])]));
  const payload = { company: 'HOUZS', method: 'PATCH', path: PATH, body, beforePath: BEFORE_PATH, fingerprint, tier, module: 'fleet', routeKey: 'PATCH /api/fleet-maintenance/breakdowns/:caseId', recipients: [], reviewPin: '' };
  const id = await createPendingAction(d, { tokenId: 'tok_ai', userId: maker.id, kind: ROUTE_ACTION_KIND, payload, summary: 'ZZTEST breakdown notes', ttlMs: 600_000 });
  const row = (await claimPendingAction(d, id, 'tok_ai', maker.id, 'confirmed', true)) as PendingAction;
  const out = await confirmRouteAction(deps, row, 'zztest-client', tier === 'high');
  expect(out.isError).toBe(false);
  return id;
}

describePg('Undo of an AI change on Postgres', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    admin = postgres(url, { max: 1, onnotice: () => {}, connection: { search_path: SCHEMA } });
    await admin.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await admin.unsafe(`CREATE SCHEMA ${SCHEMA}`);
    await applyMigrations(admin);
    client = postgres(url, { max: 1, prepare: false, onnotice: () => {}, connection: { search_path: SCHEMA } });
    d = d1Compat(() => client) as unknown as Env['DB'];
  });

  afterAll(async () => {
    if (admin) await admin.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await Promise.all([admin, client].filter(Boolean).map((c) => c.end()));
  });

  beforeEach(async () => {
    await admin.unsafe('DELETE FROM mcp_pending_actions');
    await admin.unsafe('DELETE FROM mcp_ai_changes');
  });

  test('the migration applies a second time cleanly', async () => {
    await expect(applyMigrations(admin)).resolves.toBeUndefined();
  });

  test('a field edit is recorded with its reverse; Undo files the reverse for Approve, which runs it once and marks the original undone', async () => {
    const w: World = { record: { notes: 'ZZTEST before', severity: 'low' }, writes: [], modules: ALL_ON };
    const cid = await aiChange(w, { notes: 'ZZTEST after' });
    const [listed] = await listAiChanges(d, maker, false);
    expect(listed).toMatchObject({ id: cid, status: 'open', canUndo: true, putBack: 'notes: ZZTEST before' });

    const u = await proposeUndo(d, depsFor(maker, w), cid);
    expect(u).toMatchObject({ ok: true, status: 202 });
    expect(w.writes).toHaveLength(1);
    expect((await listAiChanges(d, maker, false))[0]?.status).toBe('undo_waiting');
    expect(await claimPendingAction(d, u.approvalId!, 'tok_ai', maker.id, 'confirmed', true)).toBeNull();
    expect((await listAwaitingApproval(d, maker.id)).map((a) => a.id)).toEqual([u.approvalId]);
    expect((await proposeUndo(d, depsFor(maker, w), cid)).status).toBe(409);

    const row = (await takeAwaitingApproval(d, u.approvalId!, maker.id, 'approved')) as PendingAction;
    expect(row.tokenId).toBe(UNDO_TOKEN_ID);
    expect(row.payload.undoOf).toBe(cid);
    const refusedInChat = await confirmRouteAction(depsFor(maker, w), row, 'zztest-client', false);
    expect(refusedInChat.note).toBe('undo outside the ERP approval');
    expect(w.writes).toHaveLength(1);
    const ran = await confirmRouteAction(depsFor(maker, w), row, 'erp-approval', true);
    expect(ran.isError).toBe(false);
    expect(w.writes.at(-1)).toEqual({ path: PATH, body: { notes: 'ZZTEST before' } });
    const after = await listAiChanges(d, maker, false);
    expect(after.find((r) => r.id === cid)?.status).toBe('undone');
    expect(after.find((r) => r.id === u.approvalId)?.status).toBe('is_undo');
    expect((await proposeUndo(d, depsFor(maker, w), u.approvalId!)).status).toBe(409);
    const n = await admin.unsafe('SELECT count(*)::int AS n FROM mcp_ai_changes');
    expect(n[0]?.n).toBe(2);
  });

  test('refused when the record moved since the AI change (stale)', async () => {
    const w: World = { record: { notes: 'ZZTEST before' }, writes: [], modules: ALL_ON };
    const cid = await aiChange(w, { notes: 'ZZTEST after' });
    w.record.notes = 'ZZTEST edited by a person';
    const u = await proposeUndo(d, depsFor(maker, w), cid);
    expect(u.status).toBe(409);
    expect(u.text).toMatch(/changed after the AI's change/);
    expect(await listAwaitingApproval(d, maker.id)).toEqual([]);
  });

  test('only the person who made it or a super admin; another person gets "unknown"', async () => {
    const w: World = { record: { notes: 'ZZTEST before' }, writes: [], modules: ALL_ON };
    const cid = await aiChange(w, { notes: 'ZZTEST after' });
    expect((await proposeUndo(d, depsFor(other, w), cid)).status).toBe(404);
    expect(await listAiChanges(d, other, true)).toEqual([]);
    expect((await listAiChanges(d, superAdmin, true)).map((r) => r.canUndo)).toEqual([true]);
    const u = await proposeUndo(d, depsFor(superAdmin, w), cid);
    expect(u.ok).toBe(true);
    expect((await listAwaitingApproval(d, superAdmin.id)).map((a) => a.id)).toEqual([u.approvalId]);
  });

  test('not after 7 days', async () => {
    const w: World = { record: { notes: 'ZZTEST before' }, writes: [], modules: ALL_ON };
    const cid = await aiChange(w, { notes: 'ZZTEST after' });
    const u = await proposeUndo(d, depsFor(maker, w), cid, Date.now() + UNDO_WINDOW_MS + 60_000);
    expect(u.status).toBe(410);
  });

  test("gated at the higher of the original's tier and the reverse's own: a high original stays high", async () => {
    const w: World = { record: { notes: 'ZZTEST before' }, writes: [], modules: ALL_ON };
    const cid = await aiChange(w, { notes: 'ZZTEST after' }, 'high');
    const highOff: ModuleSwitches = { ...ALL_ON, fleet: { on: true, high: false } };
    const refused = await proposeUndo(d, depsFor(maker, { ...w, modules: highOff }), cid);
    expect(refused.status).toBe(403);
    expect(refused.text).toMatch(/High-risk changes in fleet/i);
    const u = await proposeUndo(d, depsFor(maker, w), cid);
    const row = (await takeAwaitingApproval(d, u.approvalId!, maker.id, 'approved')) as PendingAction;
    expect(row.payload.gateTier).toBe('high');
  });

  test('the reverse of a money or status field is high even when the original was normal', async () => {
    const w: World = { record: { status: 'open' }, writes: [], modules: ALL_ON };
    const cid = await aiChange(w, { status: 'closed' }, 'high');
    const highOff: ModuleSwitches = { ...ALL_ON, fleet: { on: true, high: false } };
    await admin.unsafe(`UPDATE mcp_ai_changes SET tier = 'normal' WHERE id = '${cid}'`);
    expect((await proposeUndo(d, depsFor(maker, { ...w, modules: highOff }), cid)).status).toBe(403);
  });

  test('a create or an action has no Undo: it says why, and nothing is filed', async () => {
    const w: World = { record: {}, writes: [], modules: ALL_ON };
    const deps = depsFor(maker, w);
    const payload = { company: 'HOUZS', method: 'POST', path: '/api/fleet-maintenance/breakdowns', body: { notes: 'ZZTEST' }, beforePath: null, fingerprint: null, tier: 'normal', module: 'fleet', recipients: [], reviewPin: '' };
    const id = await createPendingAction(d, { tokenId: 'tok_ai', userId: maker.id, kind: ROUTE_ACTION_KIND, payload, summary: 'ZZTEST new breakdown', ttlMs: 600_000 });
    const row = (await claimPendingAction(d, id, 'tok_ai', maker.id, 'confirmed', true)) as PendingAction;
    const route = matchRoute('PATCH', PATH)!.route;
    await recordAiChange(d, maker, row, { route, tier: 'normal', company: 'HOUZS', before: null, after: { id: 'ZZTEST-2' }, body: { notes: 'ZZTEST' } });
    const [listed] = await listAiChanges(d, maker, false);
    expect(listed).toMatchObject({ status: 'cannot', canUndo: false });
    expect(listed?.reason).toMatch(/nothing is deleted/);
    expect((await proposeUndo(d, deps, id)).status).toBe(409);
  });
});
