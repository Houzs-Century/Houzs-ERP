/* The two duplicate keys a command transaction tolerates (pwp_codes, sync_command)
 * must leave it able to commit: the driver fails a begin() for any query that
 * failed outside its own savepoint. Invented data. */
import { readFile } from 'node:fs/promises';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { connect } from './lib/stock-world';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

const db = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock('../src/db/pg', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getSql: () => db.tx }));

const { runScmPgCommand } = await import('../src/scm/lib/pg-supabase-transaction');
const { enqueueAmendmentCommand } = await import('../src/scm/lib/amendment-command');

let sql: Sql;
const context = () => ({
  env: { DATABASE_URL: url },
  get: () => undefined,
  json: (body: unknown, status = 200) => new Response(JSON.stringify(body), { status }),
});
type Sb = Parameters<Parameters<typeof runScmPgCommand>[1]>[0];
const command = (run: (sb: Sb) => Promise<unknown>) =>
  runScmPgCommand(context(), async (sb) => new Response(JSON.stringify(await run(sb)), { status: 200 }));
const codes = async () => (await sql<Array<{ code: string }>>`SELECT code FROM scm.pwp_codes ORDER BY code`).map((r) => r.code);
const amendment = { entityKey: 'AMD-1', action: 'withdraw', payload: {}, requestedBy: 9, companyId: 1 } as unknown as Parameters<typeof enqueueAmendmentCommand>[1];

beforeAll(async () => {
  if (!url) return;
  sql = connect(url);
  db.tx = connect(url);
  await sql.unsafe('CREATE SCHEMA IF NOT EXISTS scm; DROP TABLE IF EXISTS scm.pwp_codes, scm.sync_command');
  await sql.unsafe('CREATE TABLE scm.pwp_codes (code text PRIMARY KEY, status text)');
  await sql.unsafe(await readFile(new URL('../src/db/migrations-pg/0127_scm_sync_command.sql', import.meta.url), 'utf8'));
});
beforeEach(async () => {
  if (!url) return;
  await sql.unsafe('TRUNCATE scm.pwp_codes, scm.sync_command');
});
afterAll(async () => { await sql?.unsafe('DROP SCHEMA IF EXISTS scm CASCADE'); await sql?.end(); await (db.tx as Sql | null)?.end(); });

describePg('a tolerated duplicate key inside a command transaction', () => {
  test('a voucher code already taken is reported, the next one is minted, and the command commits', async () => {
    await sql`INSERT INTO scm.pwp_codes (code) VALUES ('PWP-TAKEN')`;
    const res = await command(async (sb) => {
      await sb.from('pwp_codes').insert({ code: 'PWP-FIRST' });
      const taken = await sb.from('pwp_codes').insert({ code: 'PWP-TAKEN' });
      const next = await sb.from('pwp_codes').insert({ code: 'PWP-NEXT' });
      return { refused: taken.error?.message ?? null, next: next.error };
    });
    expect(await res.json()).toMatchObject({ refused: expect.stringMatching(/duplicate key/), next: null });
    expect(res.status).toBe(200);
    expect(await codes()).toEqual(['PWP-FIRST', 'PWP-NEXT', 'PWP-TAKEN']);
  });

  test('an amendment command enqueued twice answers with the first row, and the command commits', async () => {
    const first = await (await command((sb) => enqueueAmendmentCommand(sb as never, amendment))).json() as { row: { id: string }; created: boolean };
    const res = await command(async (sb) => {
      const again = await enqueueAmendmentCommand(sb as never, amendment);
      await sb.from('pwp_codes').insert({ code: 'PWP-AFTER' });
      return again;
    });
    expect(await res.json()).toMatchObject({ created: false, row: { id: first.row.id } });
    expect(await codes()).toEqual(['PWP-AFTER']);
  });

  test('any other duplicate key still rolls the whole command back', async () => {
    await sql`INSERT INTO scm.pwp_codes (code) VALUES ('PWP-TAKEN')`;
    const res = await command(async (sb) => {
      await sb.from('pwp_codes').insert({ code: 'PWP-FIRST' });
      await sb.from('pwp_codes').update({ code: 'PWP-TAKEN' }).eq('code', 'PWP-FIRST');
      return {};
    });
    expect(res.status).toBe(500);
    expect(await codes()).toEqual(['PWP-TAKEN']);
  });
});
