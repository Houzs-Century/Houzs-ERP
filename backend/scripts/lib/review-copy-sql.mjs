// The SQL backend/scripts/review-copy-setup.mjs sends. Each builder returns ONE
// explicit transaction, so it can go through any route that takes a file and
// still land whole or not at all. No shebang: a test imports it.

export const ARCHIVED = ['archive_houzs_20260612', 'archive_houzs_20260612_scm'];
const ORIGINAL = ['public', 'scm'];
const SHUT = ['anon', 'authenticated', 'service_role', 'authenticator', 'review_app'];

const list = (values) => values.map((v) => `'${v}'`).join(', ');
const one = (begin, parts, end = 'COMMIT') => `${[begin, ...parts.map((p) => p.trim().replace(/;$/, '')), end].join(';\n')};\n`;

/* Exact rows per table of the earlier content, keyed by its ORIGINAL schema. */
const counts = (schemas) => `
  SELECT CASE n.nspname ${ARCHIVED.map((a, i) => `WHEN '${a}' THEN '${ORIGINAL[i]}'`).join(' ')} ELSE n.nspname::text END || '.' || c.relname AS name,
         (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text AS n
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname IN (${list(schemas)}) AND c.relkind IN ('r', 'm') AND c.relispopulated
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
                      WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')`;

const asObject = (from) => `(SELECT coalesce(json_object_agg(name, n ORDER BY name), '{}'::json) FROM (${from}) q)`;

const same = `
  DO $same$ BEGIN
    IF EXISTS ((SELECT * FROM review_before EXCEPT SELECT * FROM review_after)
               UNION ALL (SELECT * FROM review_after EXCEPT SELECT * FROM review_before)) THEN
      RAISE EXCEPTION 'the row counts per table differ from before; nothing was changed';
    END IF;
  END $same$`;

const movedReport = `
  SELECT json_build_object(
    'counts', ${asObject('SELECT * FROM review_after')},
    'stayed', (SELECT coalesce(json_agg(extname), '[]'::json) FROM pg_extension
                WHERE extnamespace::regnamespace::text IN (${list(ARCHIVED)}))
  )::text AS report`;

/** archive.sql with the counts and the closing proofs around it; `rollback` makes it a rehearsal. */
export function archiveTransaction({ file, verifier, rollback }) {
  if (!/^SCRAM-SHA-256\$[0-9]+:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(verifier)) {
    throw new Error('not a SCRAM-SHA-256 verifier');
  }
  return one('BEGIN', [
    `SELECT set_config('review.verifier', '${verifier}', true)`,
    `CREATE TEMP TABLE review_before ON COMMIT DROP AS ${counts(ORIGINAL)}`,
    file,
    `CREATE TEMP TABLE review_after ON COMMIT DROP AS ${counts(ARCHIVED)}`,
    same,
    movedReport,
  ], rollback ? 'ROLLBACK' : 'COMMIT');
}

export function reverseTransaction({ file }) {
  return one('BEGIN', [
    `CREATE TEMP TABLE review_before ON COMMIT DROP AS ${counts(ARCHIVED)}`,
    file,
    `CREATE TEMP TABLE review_after ON COMMIT DROP AS ${counts(ORIGINAL)}`,
    same,
    movedReport,
  ]);
}

const read = (query) => one('BEGIN READ ONLY', [query]);

export const surveyTransaction = () => read(`
  SELECT json_build_object(
    'moved', to_regnamespace('archive_houzs_20260612') IS NOT NULL,
    'tables', (SELECT coalesce(json_agg(schema || ' ' || n ORDER BY schema), '[]'::json) FROM (
                 SELECT n.nspname AS schema, count(*) AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE c.relkind IN ('r', 'p') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' GROUP BY 1) t),
    'extensions', (SELECT coalesce(json_agg(extname || ' (' || extnamespace::regnamespace::text || ')' ORDER BY extname), '[]'::json) FROM pg_extension),
    'others', (SELECT coalesce(json_agg(role || ' (' || schema || ')' ORDER BY role, schema), '[]'::json) FROM (
                 SELECT DISTINCT n.nspname AS schema, pg_get_userbyid(a.grantee) AS role
                   FROM pg_namespace n, aclexplode(n.nspacl) a
                  WHERE n.nspname IN ('public', 'scm') AND a.grantee <> 0 AND a.grantee <> n.nspowner
                    AND pg_get_userbyid(a.grantee) NOT IN (${list(SHUT)}, current_user::text)
                    AND NOT (SELECT rolsuper FROM pg_roles WHERE oid = a.grantee)) o),
    'cron', to_regclass('cron.job') IS NOT NULL
  )::text AS report`);

/** What a fresh connection reads after a move: who can still get in, and every row count. */
export const movedCheckTransaction = () => read(`
  SELECT json_build_object(
    'entry', (SELECT coalesce(json_agg(r.role || ' can enter ' || n.nspname), '[]'::json)
                FROM pg_namespace n, unnest(ARRAY[${list(SHUT)}]) AS r(role)
               WHERE n.nspname IN (${list(ARCHIVED)})
                 AND CASE WHEN to_regrole(r.role) IS NULL THEN false ELSE has_schema_privilege(r.role, n.oid, 'USAGE') END),
    'there', to_regnamespace('archive_houzs_20260612') IS NOT NULL,
    'counts', ${asObject(counts(ARCHIVED))}
  )::text AS report`);

export const reversedCheckTransaction = () => read(`
  SELECT json_build_object(
    'gone', to_regnamespace('archive_houzs_20260612') IS NULL,
    'login', (SELECT rolcanlogin FROM pg_roles WHERE rolname = 'review_app'),
    'counts', ${asObject(counts(ORIGINAL))}
  )::text AS report`);

export const stateTransaction = (probes = []) => read(`
  SELECT json_build_object(
    'moved', to_regnamespace('archive_houzs_20260612') IS NOT NULL OR to_regnamespace('review_copy') IS NOT NULL,
    'login', (SELECT rolcanlogin FROM pg_roles WHERE rolname = 'review_app'),
    'left', (SELECT coalesce(json_agg(nspname), '[]'::json) FROM pg_namespace WHERE nspname IN (${list(['-', ...probes])}))
  )::text AS report`);

/* Two files that must leave nothing behind: one fails half way, one rolls back. */
export const failingProbe = (name) => one('BEGIN', [`CREATE SCHEMA ${name}`, 'SELECT 1/0']);
export const rollbackProbe = (name) => one('BEGIN', [`CREATE SCHEMA ${name}`], 'ROLLBACK');
