import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { buildLocalSchema } from '../scripts/review-copy/local-schema.mjs';
import { dropThrowaway, open, withDatabase } from '../scripts/review-copy/throwaway.mjs';

/* The review copy as the store reviewer meets it: rehearse.mjs builds the copy,
 * starts the app over it, signs in and opens every phone menu screen, one record
 * per list and the main create forms (screens.mjs).
 * The source schema is what the repo can rebuild (local-schema.mjs); the
 * workflow runs the same rehearsal on production's structure.
 * SKIPPED, not failed, without TEST_DATABASE_URL and a PostgREST
 * (`postgrest` on the path, POSTGREST_BIN or POSTGREST_IMAGE). */

const url = process.env.TEST_DATABASE_URL ?? '';
const hasRest = () => {
  if (process.env.POSTGREST_BIN || process.env.POSTGREST_IMAGE) return true;
  try {
    execFileSync('postgrest', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const describeApp = url && hasRest() ? describe : describe.skip;
const SOURCE = 'review_copy_screens_source_test';

describeApp('the review copy opens', () => {
  beforeAll(async () => {
    const admin = open(url);
    await admin.unsafe(`DROP DATABASE IF EXISTS ${SOURCE} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${SOURCE}`);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await admin.unsafe(`DO $$ BEGIN CREATE ROLE ${role}; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    }
    await admin.end();
    const source = open(withDatabase(url, SOURCE));
    await buildLocalSchema(source);
    await source.unsafe("CREATE TABLE public._pg_migrations (filename text PRIMARY KEY, checksum text); INSERT INTO public._pg_migrations VALUES ('0001_a.sql','x')");
    await source.end();
  }, 300_000);

  afterAll(async () => {
    await dropThrowaway(url, [SOURCE]);
  });

  test('every menu screen answers the reviewer with something to show', async () => {
    const { stdout } = await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../scripts/review-copy/rehearse.mjs', import.meta.url))], {
      env: { ...process.env, PRODUCTION_DATABASE_URL: withDatabase(url, SOURCE), REHEARSAL_DATABASE_URL: url },
    });
    expect(stdout).toContain('rehearsal passed');
  }, 420_000);
});
