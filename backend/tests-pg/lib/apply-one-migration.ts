import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Sql } from 'postgres';
import { splitSqlStatements } from '../../scripts/lib/split-sql.mjs';

const migrationsDir = fileURLToPath(new URL('../../src/db/migrations-pg/', import.meta.url));

/** Runs the one migration whose name ends in `suffix` the way pg-migrate does: split, then one transaction. */
export async function applyOneMigration(sql: Sql, suffix: string): Promise<void> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected one *${suffix}, found ${files.length}`);
  const statements = splitSqlStatements(await readFile(join(migrationsDir, files[0]!), 'utf8')) as string[];
  await sql.begin(async (tx) => {
    await tx.unsafe('RESET search_path');
    for (const s of statements) await tx.unsafe(s);
  });
}
