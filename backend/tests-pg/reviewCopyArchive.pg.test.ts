import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newPassword, scramVerifier } from '../scripts/lib/review-copy-target.mjs';

/* backend/scripts/review-copy/{archive,reverse}.sql against a real server.
 *
 * The admin here is NOT a superuser, because the hosted project's is not: it
 * owns the database and may manage roles. Runs in its own database; roles are
 * cluster-wide, so review_app is dropped before and after.
 * SKIPPED, not failed, without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

const DB = 'review_copy_archive_test';
const ADMIN = 'review_copy_admin';
const READER = 'review_copy_old_reader';
const ARCHIVE = 'archive_houzs_20260612';
const SHUT = ['anon', 'authenticated', 'service_role', 'authenticator', 'review_app'];
const sqlFile = (name: string) => readFileSync(new URL(`../scripts/review-copy/${name}`, import.meta.url), 'utf8');

const address = (user: string, password: string) => {
  const u = new URL(url);
  u.username = user;
  u.password = password;
  u.pathname = `/${DB}`;
  return u.toString();
};
const open = (to: string) => postgres(to, { max: 1, prepare: false, onnotice: () => {} });

/** Every grant on the two schemas and what is in them, as effective entries. */
async function grants(db: Sql) {
  const rows = await db`
    WITH ns AS (SELECT oid, nspname, nspacl, nspowner FROM pg_namespace WHERE nspname IN ('public', 'scm')),
    objects AS (
      SELECT 'schema ' || nspname AS object, coalesce(nspacl, acldefault('n', nspowner)) AS acl FROM ns
      UNION ALL SELECT ns.nspname || '.' || c.relname, coalesce(c.relacl, acldefault(CASE c.relkind WHEN 'S' THEN 's'::"char" ELSE 'r'::"char" END, c.relowner))
        FROM pg_class c JOIN ns ON ns.oid = c.relnamespace WHERE c.relkind IN ('r', 'v', 'm', 'S')
      UNION ALL SELECT ns.nspname || '.' || c.relname || '.' || a.attname, a.attacl
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN ns ON ns.oid = c.relnamespace WHERE a.attacl IS NOT NULL
      UNION ALL SELECT ns.nspname || '.' || p.proname || '()', coalesce(p.proacl, acldefault('f', p.proowner))
        FROM pg_proc p JOIN ns ON ns.oid = p.pronamespace
      UNION ALL SELECT 'default ' || ns.nspname || ' ' || d.defaclobjtype::text, d.defaclacl
        FROM pg_default_acl d JOIN ns ON ns.oid = d.defaclnamespace
    )
    SELECT object || ' ' || coalesce(r.rolname, 'PUBLIC') || ' ' || x.privilege_type AS line
      FROM objects o CROSS JOIN LATERAL aclexplode(o.acl) x LEFT JOIN pg_roles r ON r.oid = x.grantee
     ORDER BY 1`;
  return rows.map((r) => r.line as string);
}

const counts = async (db: Sql, pub: string, scm: string) => {
  const out: Record<string, string> = {};
  for (const [schema, table] of [[pub, 'users'], [pub, 'orders'], [pub, 'users_by_name'], [scm, 'stock']]) {
    const [row] = await db`SELECT count(*)::text AS n FROM ${db(schema)}.${db(table)}`;
    out[table] = row.n;
  }
  return out;
};

const code = async (run: () => Promise<unknown>) => {
  try {
    await run();
    return 'allowed';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
};

describePg('the review database archive', () => {
  let root: Sql;
  let admin: Sql;
  const adminPassword = newPassword();
  const appPassword = newPassword();
  const madeRoles: string[] = [];

  const run = (name: string) =>
    admin.begin(async (tx) => {
      await tx`SELECT set_config('review.verifier', ${scramVerifier(appPassword)}, true)`;
      await tx.unsafe(sqlFile(name));
    });

  const dropAll = async () => {
    await root.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await root.unsafe('DROP ROLE IF EXISTS review_app');
    await root.unsafe(`DROP ROLE IF EXISTS ${READER}`);
    const [admins] = await root`SELECT 1 AS x FROM pg_roles WHERE rolname = ${ADMIN}`;
    if (!admins) return;
    await root.unsafe(`REVOKE SET ON PARAMETER pgrst.db_schemas FROM ${ADMIN}`);
    await root.unsafe('ALTER ROLE authenticator RESET pgrst.db_schemas');
    await root.unsafe(`DROP ROLE ${ADMIN}`);
  };

  beforeAll(async () => {
    root = postgres(url, { max: 1, onnotice: () => {} });
    await dropAll();
    for (const role of ['anon', 'authenticated', 'service_role', 'authenticator']) {
      const [there] = await root`SELECT 1 AS x FROM pg_roles WHERE rolname = ${role}`;
      if (there) continue;
      await root.unsafe(`CREATE ROLE ${role} NOLOGIN${role === 'service_role' ? ' BYPASSRLS' : ''}`);
      madeRoles.push(role);
    }
    await root.unsafe(`CREATE ROLE ${ADMIN} LOGIN CREATEROLE CREATEDB PASSWORD '${adminPassword}'`);
    for (const role of ['anon', 'authenticated', 'service_role', 'authenticator']) {
      await root.unsafe(`GRANT ${role} TO ${ADMIN} WITH ADMIN OPTION, INHERIT FALSE`);
    }
    // The hosted project lets its admin set the REST settings; say the same here.
    await root.unsafe(`GRANT SET ON PARAMETER pgrst.db_schemas TO ${ADMIN}`);
    await root.unsafe(`CREATE DATABASE ${DB} OWNER ${ADMIN}`);
    await root.unsafe(`CREATE ROLE ${READER} NOLOGIN`);

    admin = open(address(ADMIN, adminPassword));
    await admin.unsafe(`
      CREATE EXTENSION pg_trgm SCHEMA public;
      CREATE EXTENSION citext SCHEMA public;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role, authenticator;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
      CREATE TABLE public.users (id serial PRIMARY KEY, name text);
      CREATE TABLE public.orders (id serial PRIMARY KEY, user_id int REFERENCES public.users);
      INSERT INTO public.users (name) VALUES ('a'), ('b'), ('c');
      INSERT INTO public.orders (user_id) VALUES (1), (2);
      CREATE MATERIALIZED VIEW public.users_by_name AS SELECT name FROM public.users;
      CREATE VIEW public.order_names AS SELECT u.name FROM public.orders o JOIN public.users u ON u.id = o.user_id;
      CREATE FUNCTION public.user_count() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT count(*) FROM public.users';
      GRANT SELECT (name) ON public.users TO PUBLIC;
      CREATE SCHEMA scm;
      GRANT USAGE ON SCHEMA scm TO service_role;
      CREATE TABLE scm.stock (id int);
      INSERT INTO scm.stock VALUES (1);
      GRANT ALL ON scm.stock TO service_role;
      ALTER TABLE public.users ADD COLUMN email public.citext;
      UPDATE public.users SET email = name || '@example.test';
      CREATE INDEX users_name_trgm ON public.users USING gin (name public.gin_trgm_ops);
      GRANT USAGE ON SCHEMA public TO ${READER};
      GRANT SELECT ON public.users TO ${READER};
    `);
  }, 60_000);

  afterAll(async () => {
    await admin?.end();
    await dropAll();
    for (const role of madeRoles) await root.unsafe(`DROP ROLE IF EXISTS ${role}`);
    await root?.end();
  }, 60_000);

  let grantsBefore: string[];
  let countsBefore: Record<string, string>;

  /** Columns, indexes and rows of the earlier content, as they stand. */
  const archived = async () => ({
    columns: await admin`SELECT table_schema, table_name, column_name, udt_name FROM information_schema.columns
      WHERE table_schema LIKE 'archive\\_%' ORDER BY 1, 2, 3`,
    indexes: await admin`SELECT schemaname, indexname, indexdef FROM pg_indexes WHERE schemaname LIKE 'archive\\_%' ORDER BY 1, 2`,
    rows: await admin.unsafe(`SELECT id, name, email::text FROM ${ARCHIVE}.users ORDER BY id`),
  });

  test('an extension the admin may not move stops the whole file', async () => {
    const before = await grants(admin);
    await expect(run('archive.sql')).rejects.toThrow(/must be owner/);
    expect(await grants(admin)).toEqual(before);
    const [left] = await admin`
      SELECT to_regnamespace(${ARCHIVE}) IS NULL AS untouched, to_regnamespace('review_copy') IS NULL AS clean,
             (SELECT count(*)::int FROM pg_roles WHERE rolname = 'review_app') AS login`;
    expect(left).toEqual({ untouched: true, clean: true, login: 0 });
    // Stands in for the hosted project's rule that its admin may move extensions.
    await root.unsafe(`GRANT "${new URL(url).username}" TO ${ADMIN}`);
  }, 60_000);

  test('moves the content, keeping every row, and shuts it to all five roles', async () => {
    grantsBefore = await grants(admin);
    countsBefore = await counts(admin, 'public', 'scm');
    await run('archive.sql');
    expect(await counts(admin, ARCHIVE, `${ARCHIVE}_scm`)).toEqual(countsBefore);

    const su = open(address(new URL(url).username, new URL(url).password));
    try {
      for (const role of SHUT) {
        for (const target of [`${ARCHIVE}.users`, `${ARCHIVE}.users_by_name`, `${ARCHIVE}_scm.stock`]) {
          const result = await code(() => su.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL ROLE ${role}`);
            await tx.unsafe(`SELECT * FROM ${target}`);
          }));
          expect([role, target, result]).toEqual([role, target, '42501']);
        }
      }
    } finally {
      await su.end();
    }
  }, 60_000);

  test('review_app signs in with the password, owns the new schemas and cannot touch the archive', async () => {
    const app = open(address('review_app', appPassword));
    try {
      const [me] = await app`
        SELECT (SELECT count(*)::int FROM pg_auth_members WHERE member = current_user::regrole) AS memberships,
               (SELECT rolbypassrls OR rolsuper OR rolcreaterole FROM pg_roles WHERE rolname = current_user) AS powerful,
               (SELECT rolconnlimit FROM pg_roles WHERE rolname = current_user) AS connections,
               current_setting('search_path') AS path`;
      expect(me).toEqual({ memberships: 0, powerful: false, connections: 10, path: '"$user", public, extensions' });
      for (const statement of [
        `SELECT * FROM ${ARCHIVE}.users`,
        `SELECT ${ARCHIVE}.user_count()`,
        `DROP TABLE ${ARCHIVE}.users`,
        `DROP SCHEMA ${ARCHIVE} CASCADE`,
        `ALTER SCHEMA ${ARCHIVE} RENAME TO mine`,
        `GRANT USAGE ON SCHEMA ${ARCHIVE} TO review_app`,
        'SELECT * FROM review_copy.restore',
        'DROP TABLE review_copy.moved_schema',
      ]) {
        const result = await code(() => app.unsafe(statement));
        // GRANT without the right only warns; the next assertion shows it gave nothing.
        if (statement.startsWith('GRANT')) continue;
        expect([statement, result]).toEqual([statement, '42501']);
      }
      expect(await code(() => app.unsafe(`SET ROLE ${ADMIN}`))).toBe('42501');
      const [entry] = await app`SELECT has_schema_privilege(${ARCHIVE}, 'USAGE') AS enters`;
      expect(entry.enters).toBe(false);
      // What it must be able to build with: the moved extensions, from their own schema.
      await app.unsafe('CREATE TABLE public.seed (name text); CREATE INDEX ON public.seed USING gin (name gin_trgm_ops); CREATE TABLE scm.seed (id int)');
      const [rest] = await admin`SELECT setconfig FROM pg_db_role_setting WHERE setrole = 'authenticator'::regrole`;
      expect(rest.setconfig).toContain('pgrst.db_schemas=public, scm');
    } finally {
      await app.end();
    }
  }, 60_000);

  test('a rebuild by review_app, dropping its schemas, leaves the earlier content and its extensions whole', async () => {
    const before = await archived();
    expect(before.indexes.map((i) => i.indexname)).toContain('users_name_trgm');
    expect(before.columns.map((c) => c.udt_name)).toContain('citext');
    const app = open(address('review_app', appPassword));
    try {
      await app.begin(async (tx) => {
        await tx.unsafe(`DROP SCHEMA public CASCADE; DROP SCHEMA scm CASCADE;
          CREATE SCHEMA public; CREATE SCHEMA scm; GRANT USAGE ON SCHEMA public, scm TO service_role;
          CREATE TABLE public.seed (name text, email extensions.citext);
          CREATE INDEX ON public.seed USING gin (name extensions.gin_trgm_ops);
          CREATE TABLE scm.seed (id int)`);
      });
      for (const extension of ['citext', 'pg_trgm']) {
        expect(await code(() => app.unsafe(`DROP EXTENSION ${extension} CASCADE`))).toBe('42501');
      }
      expect(await code(() => app.unsafe('DROP SCHEMA extensions CASCADE'))).toBe('42501');
    } finally {
      await app.end();
    }
    expect(await archived()).toEqual(before);
    expect(await counts(admin, ARCHIVE, `${ARCHIVE}_scm`)).toEqual(countsBefore);
  }, 60_000);

  test('a role with a grant of its own loses its way into the archive', async () => {
    const [entry] = await admin`SELECT has_schema_privilege(${READER}, ${ARCHIVE}, 'USAGE') AS enters`;
    expect(entry.enters).toBe(false);
  });

  test('a second run is refused and changes nothing', async () => {
    await expect(run('archive.sql')).rejects.toThrow(/already been moved/);
    expect(await counts(admin, ARCHIVE, `${ARCHIVE}_scm`)).toEqual(countsBefore);
  });

  test('reverse puts names, rows and grants back and switches the login off', async () => {
    // An extension recorded as moved but no longer installed does not stop it.
    await admin`INSERT INTO review_copy.moved_extension VALUES ('gone_since', 'public')`;
    await run('reverse.sql');
    expect(await counts(admin, 'public', 'scm')).toEqual(countsBefore);
    expect(await grants(admin)).toEqual(grantsBefore);
    const [left] = await admin`
      SELECT to_regnamespace(${ARCHIVE}) IS NULL AS gone, to_regnamespace('review_copy') IS NULL AS clean,
             (SELECT string_agg(DISTINCT extnamespace::regnamespace::text, ',') FROM pg_extension WHERE extname IN ('pg_trgm', 'citext')) AS trgm,
             (SELECT rolcanlogin FROM pg_roles WHERE rolname = 'review_app') AS login,
             (SELECT count(*)::int FROM pg_namespace WHERE nspname LIKE 'review\\_retired\\_%') AS retired`;
    expect(left).toEqual({ gone: true, clean: true, trgm: 'public', login: false, retired: 2 });
    await expect(run('reverse.sql')).rejects.toThrow(/no record of a move/);
  }, 60_000);

  test('it can be moved aside again after a reverse', async () => {
    await run('archive.sql');
    expect(await counts(admin, ARCHIVE, `${ARCHIVE}_scm`)).toEqual(countsBefore);
    await run('reverse.sql');
    expect(await grants(admin)).toEqual(grantsBefore);
  }, 60_000);

  test('a SECURITY DEFINER routine elsewhere that reads the content stops the file', async () => {
    await admin.unsafe(`CREATE SCHEMA other; GRANT USAGE ON SCHEMA other TO service_role;
      CREATE FUNCTION other.peek() RETURNS bigint LANGUAGE sql SECURITY DEFINER BEGIN ATOMIC SELECT count(*) FROM public.users; END`);
    try {
      await expect(run('archive.sql')).rejects.toThrow(/SECURITY DEFINER routine other\.peek/);
      await admin.unsafe(`CREATE OR REPLACE FUNCTION other.peek() RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER
        AS 'BEGIN RETURN (SELECT count(*) FROM ${ARCHIVE}.users); END'`);
      await expect(run('archive.sql')).rejects.toThrow(/SECURITY DEFINER routine other\.peek/);
      expect(await grants(admin)).toEqual(grantsBefore);
    } finally {
      await admin.unsafe('DROP SCHEMA other CASCADE');
    }
  }, 60_000);

  /* Each entry is [what reaches the content, how to build it, what the refusal names]. */
  test.each([
    ['a view nobody outside may read, under one they may', `
      CREATE VIEW other.base AS SELECT name FROM public.users;
      CREATE VIEW other.top AS SELECT name FROM other.base;
      GRANT SELECT ON other.top TO service_role`, /view or rule on other\.base/],
    ['a routine over such a view', `
      CREATE VIEW other.base AS SELECT name FROM public.users;
      CREATE FUNCTION other.peek() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT count(*) FROM other.base'`,
      /view or rule on other\.base/],
    ['a materialized view', `CREATE MATERIALIZED VIEW other.kept AS SELECT name FROM public.users`, /view or rule on other\.kept/],
    ['a view over a routine of the content', `CREATE VIEW other.tally AS SELECT public.user_count() AS n`, /view or rule on other\.tally/],
    ['a rule on a table elsewhere', `
      CREATE TABLE other.inbox (id int);
      CREATE TABLE other.copy (name text);
      CREATE RULE pull AS ON INSERT TO other.inbox DO ALSO INSERT INTO other.copy SELECT name FROM public.users`,
      /view or rule on other\.inbox/],
    ['a parent table of a moved table', `
      CREATE TABLE other.parent (id int);
      CREATE TABLE public.child () INHERITS (other.parent)`, /table other\.parent/],
    ['a routine with its caller\'s rights under a SECURITY DEFINER one', `
      CREATE FUNCTION other.inner_read() RETURNS bigint LANGUAGE plpgsql
        AS 'BEGIN RETURN (SELECT count(*) FROM ${ARCHIVE}.users); END';
      CREATE FUNCTION other.outer_read() RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER
        AS 'BEGIN RETURN other.inner_read(); END'`, /routine other\.inner_read/],
    ['a routine whose search path names the archive', `
      CREATE FUNCTION other.peek() RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = ${ARCHIVE}
        AS 'BEGIN RETURN (SELECT count(*) FROM users); END'`, /SECURITY DEFINER routine other\.peek/],
    ['a view using an operator of the content', `
      CREATE FUNCTION public.same(int, int) RETURNS boolean LANGUAGE sql AS 'SELECT $1 = $2';
      CREATE OPERATOR public.=== (LEFTARG = int, RIGHTARG = int, PROCEDURE = public.same);
      CREATE VIEW other.matched AS SELECT 1 OPERATOR(public.===) 1 AS x`, /view or rule on other\.matched/],
    ['a routine using an operator of the content', `
      CREATE FUNCTION public.same(int, int) RETURNS boolean LANGUAGE sql AS 'SELECT $1 = $2';
      CREATE OPERATOR public.=== (LEFTARG = int, RIGHTARG = int, PROCEDURE = public.same);
      CREATE FUNCTION other.matched() RETURNS boolean LANGUAGE sql SECURITY DEFINER
        BEGIN ATOMIC SELECT 1 OPERATOR(public.===) 1; END`, /SECURITY DEFINER routine other\.matched/],
    ['a column default that calls a routine of the content', `
      CREATE TABLE other.log (n bigint DEFAULT public.user_count())`, /column default on other\.log\.n/],
    ['a column default that reads a relation of the content', `
      CREATE TABLE other.log (n bigint DEFAULT nextval('public.users_id_seq'))`, /column default on other\.log\.n/],
    ['a column default that uses an operator of the content', `
      CREATE FUNCTION public.same(int, int) RETURNS boolean LANGUAGE sql AS 'SELECT $1 = $2';
      CREATE OPERATOR public.=== (LEFTARG = int, RIGHTARG = int, PROCEDURE = public.same);
      CREATE TABLE other.log (hit boolean DEFAULT (1 OPERATOR(public.===) 1))`, /column default on other\.log\.hit/],
  ])('%s stops the file', async (_name, build, refusal) => {
    await admin.unsafe(`CREATE SCHEMA other; GRANT USAGE ON SCHEMA other TO service_role; ${build}`);
    try {
      await expect(run('archive.sql')).rejects.toThrow(refusal);
      const [left] = await admin`SELECT to_regnamespace(${ARCHIVE}) IS NULL AS untouched`;
      expect(left.untouched).toBe(true);
    } finally {
      await admin.unsafe(`DROP TABLE IF EXISTS public.child; DROP SCHEMA other CASCADE;
        DROP OPERATOR IF EXISTS public.=== (int, int); DROP FUNCTION IF EXISTS public.same(int, int)`);
    }
  }, 60_000);

  test('a foreign table that names the archive stops the file', async () => {
    const su = open(address(new URL(url).username, new URL(url).password));
    try {
      await su.unsafe(`CREATE EXTENSION postgres_fdw SCHEMA pg_catalog;
        CREATE SERVER loopback FOREIGN DATA WRAPPER postgres_fdw;
        CREATE SCHEMA other;
        CREATE FOREIGN TABLE other.remote (name text) SERVER loopback OPTIONS (schema_name '${ARCHIVE}', table_name 'users')`);
      await expect(run('archive.sql')).rejects.toThrow(/foreign table other\.remote/);
      expect(await grants(admin)).toEqual(grantsBefore);
    } finally {
      await su.unsafe('DROP SCHEMA IF EXISTS other CASCADE; DROP EXTENSION IF EXISTS postgres_fdw CASCADE');
      await su.end();
    }
  }, 60_000);

  test('the Mac script plans, applies and reverses, printing no secret', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'review-private-'));
    const script = new URL('../scripts/review-copy-setup.mjs', import.meta.url).pathname;
    const dsn = address(ADMIN, adminPassword);
    const go = async (env: Record<string, string>) => {
      const done = await promisify(execFile)(process.execPath, [script], {
        env: { PATH: process.env.PATH, REVIEW_PROJECT_REF: 'local', REVIEW_ADMIN_DATABASE_URL: dsn, REVIEW_PRIVATE_DIR: dir, ...env },
      });
      return done.stdout + done.stderr;
    };
    try {
      const plan = await go({});
      expect(plan).toContain('PLAN ONLY');
      expect(plan).toContain(`${READER} (public)`);
      expect(await counts(admin, 'public', 'scm')).toEqual(countsBefore);
      await expect(go({ MODE: 'apply' })).rejects.toMatchObject({ code: 2 });

      const applied = await go({ MODE: 'apply', CONFIRM: 'MOVE EARLIER CONTENT ASIDE' });
      expect(applied).toContain('review_app signs in');
      const stored = readFileSync(join(dir, 'database-password'), 'utf8').trim();
      const reversed = await go({ STEP: 'reverse', MODE: 'apply', CONFIRM: 'PUT EARLIER CONTENT BACK' });
      for (const out of [plan, applied, reversed]) {
        for (const secret of [stored, adminPassword, 'SCRAM-SHA', 'postgres://']) expect(out).not.toContain(secret);
      }
      expect(await grants(admin)).toEqual(grantsBefore);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  /* The API path: a stand-in Management API that runs each query it is sent on this server. */
  test('the same script over the API plans, rehearses, applies and reverses', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'review-api-'));
    const script = new URL('../scripts/review-copy-setup.mjs', import.meta.url).pathname;
    const fake = join(dir, 'api.mjs');
    const ref = 'abcdefghijklmnopqrst';
    writeFileSync(fake, `
      import postgres from ${JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve('postgres')).href)};
      globalThis.fetch = async (address, init) => {
        if (new URL(address).pathname === '/v1/projects/${ref}') return new Response(JSON.stringify({ id: '${ref}', name: 'demo' }));
        const db = postgres(process.env.FAKE_DSN, { max: 1, prepare: false, onnotice: () => {} });
        try {
          const result = await db.unsafe(JSON.parse(init.body).query);
          const sets = Array.isArray(result[0]) ? result : [result];
          return new Response(JSON.stringify([...(sets.filter((r) => r.length).pop() ?? [])]), { status: 201 });
        } catch (error) {
          return new Response(JSON.stringify({ message: 'Failed to run sql query: ERROR: ' + error.message }), { status: 400 });
        } finally {
          await db.end();
        }
      };
    `);
    const port = new URL(url).port || '5432';
    const go = async (env: Record<string, string>) => {
      const done = await promisify(execFile)(process.execPath, ['--import', pathToFileURL(fake).href, script], {
        env: {
          PATH: process.env.PATH, REVIEW_PROJECT_REF: ref, SUPABASE_ACCESS_TOKEN: 'sbp_local-test-token', FAKE_DSN: address(ADMIN, adminPassword),
          REVIEW_POOLER_HOST: `127.0.0.1:${port}/${DB}`, REVIEW_PRIVATE_DIR: dir, ...env,
        },
      });
      return done.stdout + done.stderr;
    };
    const untouched = async () => {
      expect(await grants(admin)).toEqual(grantsBefore);
      const [left] = await admin`SELECT to_regnamespace(${ARCHIVE}) IS NULL AS a, to_regnamespace('review_copy') IS NULL AS b,
        (SELECT rolcanlogin FROM pg_roles WHERE rolname = 'review_app') AS login,
        (SELECT count(*)::int FROM pg_namespace WHERE nspname LIKE 'review\\_probe%') AS probes`;
      expect(left).toEqual({ a: true, b: true, login: false, probes: 0 });
    };
    try {
      const plan = await go({});
      expect(plan).toContain('project "demo"');
      expect(plan).toContain(`${READER} (public)`);
      await untouched();

      const rehearsed = await go({ MODE: 'rehearse' });
      expect(rehearsed).toContain('Rehearsed and rolled back');
      await untouched();

      const applied = await go({ MODE: 'apply', CONFIRM: 'MOVE EARLIER CONTENT ASIDE' });
      expect(applied).toContain('review_app signs in');
      expect(await go({ STEP: 'check' })).toContain('Checked:');
      expect(await counts(admin, ARCHIVE, `${ARCHIVE}_scm`)).toEqual(countsBefore);

      const reversed = await go({ STEP: 'reverse', MODE: 'apply', CONFIRM: 'PUT EARLIER CONTENT BACK' });
      expect(reversed).toContain('back under its own names');
      const stored = readFileSync(join(dir, 'database-password'), 'utf8').trim();
      for (const out of [plan, rehearsed, applied, reversed]) {
        for (const secret of [stored, adminPassword, 'SCRAM-SHA', 'postgres://']) expect(out).not.toContain(secret);
      }
      await untouched();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
