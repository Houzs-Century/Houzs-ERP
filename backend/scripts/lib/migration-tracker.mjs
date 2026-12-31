/**
 * Load the migration tracker without violating a read-only diagnostic.
 *
 * postgres.js query clients are callable tagged-template functions, so keeping
 * this in a small dependency-injected helper lets tests prove that dry-run and
 * verify-only execute SELECTs only against every legacy tracker shape.
 */
export async function loadAppliedMigrationRows(pg, { readOnly }) {
  const [tracker] = await pg`
    SELECT
      to_regclass('_pg_migrations') IS NOT NULL AS tracker_exists,
      EXISTS (
        SELECT 1
        FROM pg_attribute
        WHERE attrelid = to_regclass('_pg_migrations')
          AND attname = 'checksum'
          AND NOT attisdropped
      ) AS checksum_exists
  `;
  if (!readOnly && !tracker?.tracker_exists) {
    await pg`CREATE TABLE IF NOT EXISTS _pg_migrations (
      filename text PRIMARY KEY,
      checksum text,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`;
  } else if (!readOnly && !tracker.checksum_exists) {
    await pg`ALTER TABLE _pg_migrations ADD COLUMN IF NOT EXISTS checksum text`;
  }
  if (readOnly && !tracker?.tracker_exists) return [];

  if (!readOnly || tracker.checksum_exists) {
    return pg`
      SELECT filename, checksum
      FROM _pg_migrations
      ORDER BY filename
    `;
  }
  return pg`
    SELECT filename, NULL::text AS checksum
    FROM _pg_migrations
    ORDER BY filename
  `;
}

/**
 * Ask PostgREST to reload its schema cache, inside the transaction that applies
 * a migration: Postgres delivers a NOTIFY only when that transaction commits.
 */
export async function signalSchemaReload(tx) {
  await tx.unsafe("NOTIFY pgrst, 'reload schema'");
  await tx.unsafe("NOTIFY pgrst, 'reload config'");
}
