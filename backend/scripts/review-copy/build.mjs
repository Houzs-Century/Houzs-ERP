#!/usr/bin/env node
/* Builds the store-review copy's database: production's `public` and `scm` as
 * structure only (no rows), loaded as review_app, then the invented seed.
 * Run by .github/workflows/review-copy.yml; by hand, from backend/:
 *   node scripts/review-copy/build.mjs
 *
 * Needs  PRODUCTION_DATABASE_URL  read only: pg_dump of the two schemas, and the
 *                                 names and checksums of applied migrations
 *        REVIEW_DATABASE_URL      the copy, as review_app
 *        STORE_REVIEW_COPY_EMAIL  the reviewer's sign-in address
 *        REVIEW_PASSWORD_HASH     the stored form of the reviewer's password
 *        PG_DUMP                  optional, the pg_dump to use
 *
 * MODE=plan (default) on an empty copy does the whole build inside one
 * transaction, checks it and rolls it back; on a built copy it stops after the
 * read-only checks. MODE=apply needs CONFIRM="REBUILD THE REVIEW COPY": it
 * empties the two schemas, loads them, fills them and writes the marker in the
 * last transaction, then reads the shape back on a fresh connection. A build that
 * stops half way leaves no marker, so the Worker refuses the copy; run it again.
 *
 * RE-RUN: each run drops the copy's two schemas and builds them again, so there
 * are no duplicates; whatever reviewers typed is gone and dates move to today.
 *
 * The log of this repository's workflows is public: no address, password, key
 * or row is printed, and the dump stays in memory. */
import "../lib/public-log-guard.mjs";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import postgres from "postgres";
import { pgSslMode } from "../lib/pg-ssl-mode.mjs";
import { splitSqlStatements } from "../lib/split-sql.mjs";
import { deniedRefs, scrub } from "../lib/review-copy-target.mjs";
import { BUILD_SCHEMAS, EXTENSION_SCHEMA, cleanDump, endsTransaction, extensionsUsed, reviewTarget } from "../lib/review-copy-dump.mjs";
import { emptyScreens, runSeed } from "./seed.mjs";

const env = (name) => String(process.env[name] ?? "").trim();
const PRODUCTION = env("PRODUCTION_DATABASE_URL");
const REVIEW = env("REVIEW_DATABASE_URL");
const EMAIL = env("STORE_REVIEW_COPY_EMAIL").toLowerCase();
const HASH = env("REVIEW_PASSWORD_HASH");
const APPLY = env("MODE").toLowerCase() === "apply";
const CONFIRM_PHRASE = "REBUILD THE REVIEW COPY";
const ARCHIVES = ["archive_houzs_20260612", "archive_houzs_20260612_scm"];
const MARKER_ARCHIVE = ARCHIVES[0];
const GUARD = new URL("./guard.sql", import.meta.url);
const STAND_INS = new URL("../../src/review/stand-ins/seed.ts", import.meta.url);
const ROLLBACK = Symbol("plan only");
const say = (m) => console.log(m);

const open = (dsn) => postgres(dsn, { ssl: pgSslMode(dsn), prepare: false, max: 1, onnotice: () => {} });

async function dumpProduction() {
  const args = ["--schema-only", "--no-owner", "--no-privileges", "--no-comments", "--no-publications", "--no-subscriptions",
    ...BUILD_SCHEMAS.map((s) => `--schema=${s}`), PRODUCTION];
  try {
    const { stdout } = await promisify(execFile)(env("PG_DUMP") || "pg_dump", args, { maxBuffer: 256 * 1024 * 1024 });
    return stdout;
  } catch (e) {
    const line = String(e.stderr || "").split("\n").find((l) => /error/i.test(l)) ?? "no message";
    // A connection failure names the server; that part stays out of the log.
    throw new Error(`pg_dump failed: ${line.replace(/connection to server.*?failed:/, "connection failed:")}`);
  }
}

/** Every object of the two schemas, one line each, extension objects aside. */
async function shape(db, members) {
  const rows = await db`
    WITH ns AS (SELECT oid, nspname FROM pg_namespace WHERE nspname IN ${db(BUILD_SCHEMAS)}),
    ext AS (SELECT classid, objid FROM pg_depend WHERE deptype = 'e')
    SELECT 'column ' || n.nspname || '.' || c.relname || '.' || a.attname || ' ' || c.relkind::text || ' ' || format_type(a.atttypid, a.atttypmod)
             || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END AS line
      FROM pg_class c JOIN ns n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relkind IN ('r', 'p', 'v', 'm') AND NOT EXISTS (SELECT 1 FROM ext WHERE ext.classid = 'pg_class'::regclass AND ext.objid = c.oid)
    UNION ALL SELECT 'relation ' || n.nspname || '.' || c.relname || ' ' || c.relkind::text FROM pg_class c JOIN ns n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p', 'v', 'm', 'i', 'I', 'S') AND NOT EXISTS (SELECT 1 FROM ext WHERE ext.classid = 'pg_class'::regclass AND ext.objid = c.oid)
    UNION ALL SELECT 'function ' || n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
      FROM pg_proc p JOIN ns n ON n.oid = p.pronamespace
     WHERE NOT EXISTS (SELECT 1 FROM ext WHERE ext.classid = 'pg_proc'::regclass AND ext.objid = p.oid)
    UNION ALL SELECT 'trigger ' || n.nspname || '.' || c.relname || '.' || t.tgname
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN ns n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal
    UNION ALL SELECT 'constraint ' || n.nspname || '.' || k.conname || ' ' || k.contype::text
      FROM pg_constraint k JOIN ns n ON n.oid = k.connamespace
    UNION ALL SELECT 'enum ' || n.nspname || '.' || t.typname || ' ' || e.enumlabel
      FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid JOIN ns n ON n.oid = t.typnamespace`;
  // An extension's type reads with whichever schema holds it, which differs between the two databases.
  const names = new Set(members.map((m) => m.name));
  return new Set(rows.map((r) => r.line.replace(/\b(?:public|scm|extensions)\.(\w+)/g, (all, name) => (names.has(name) ? name : all))));
}

async function readSource() {
  const db = open(PRODUCTION);
  try {
    return await db.begin("isolation level repeatable read read only", async (tx) => {
      await tx.unsafe("SET LOCAL search_path = pg_catalog");
      // `is_public` marks the objects that sit where the dump would look for them under a schema it loads.
      const members = await tx`
        SELECT e.extname AS extension, o.name FROM pg_extension e
          JOIN pg_namespace n ON n.oid = e.extnamespace
          JOIN pg_depend d ON d.refclassid = 'pg_extension'::regclass AND d.refobjid = e.oid AND d.deptype = 'e'
          JOIN LATERAL (
            SELECT proname::text AS name FROM pg_proc WHERE d.classid = 'pg_proc'::regclass AND oid = d.objid
            UNION ALL SELECT typname::text FROM pg_type WHERE d.classid = 'pg_type'::regclass AND oid = d.objid
            UNION ALL SELECT opcname::text FROM pg_opclass WHERE d.classid = 'pg_opclass'::regclass AND oid = d.objid
            UNION ALL SELECT collname::text FROM pg_collation WHERE d.classid = 'pg_collation'::regclass AND oid = d.objid
          ) o ON true
         WHERE n.nspname IN ('public', 'scm', 'extensions')`;
      const migrations = await tx`SELECT filename, checksum FROM public._pg_migrations ORDER BY filename`;
      return { members, migrations, shape: await shape(tx, members) };
    });
  } finally {
    await db.end({ timeout: 5 });
  }
}

/** Stops before anything is dropped unless the copy is set up the way the build expects. */
async function preflight(tx, needed) {
  const [me] = await tx`SELECT current_user AS who, rolsuper OR rolbypassrls AS powerful FROM pg_roles WHERE rolname = current_user`;
  if (me.who !== "review_app" || me.powerful) throw new Error("the review connection is not the plain review_app login");
  const [archive] = await tx`SELECT bool_or(has_schema_privilege(oid, 'USAGE')) AS open, count(*)::int AS n
    FROM pg_namespace WHERE nspname IN ${tx(ARCHIVES)}`;
  if (!archive.n || archive.open) throw new Error("the earlier content is not archived and shut; run the archive step first");
  const owned = await tx`SELECT nspname FROM pg_namespace WHERE nspname IN ${tx(BUILD_SCHEMAS)} AND pg_get_userbyid(nspowner) <> 'review_app'`;
  if (owned.length) throw new Error(`review_app does not own ${owned.map((r) => r.nspname).join(", ")}`);
  const extensions = await tx`SELECT e.extname, n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace`;
  const stray = extensions.filter((e) => BUILD_SCHEMAS.includes(e.nspname)).map((e) => e.extname);
  if (stray.length) throw new Error(`extensions sit in a schema the rebuild drops: ${stray.join(", ")}; move them to ${EXTENSION_SCHEMA}`);
  const missing = needed.filter((name) => !extensions.some((e) => e.extname === name && e.nspname === EXTENSION_SCHEMA));
  if (missing.length) throw new Error(`the copy needs these extensions in schema ${EXTENSION_SCHEMA}: ${missing.join(", ")}`);
  const [usage] = await tx`SELECT has_schema_privilege('review_app', oid, 'USAGE') AND has_schema_privilege('service_role', oid, 'USAGE') AS ok
    FROM pg_namespace WHERE nspname = ${EXTENSION_SCHEMA}`;
  if (needed.length && !usage?.ok) throw new Error(`review_app and service_role need USAGE on schema ${EXTENSION_SCHEMA}`);
}

/** What the earlier content holds, so a drop that reached into it is undone. */
const archiveSize = async (tx) => (await tx`
  SELECT (SELECT count(*) FROM pg_class c WHERE c.relnamespace = n.oid)::int AS relations,
         (SELECT count(*) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = n.oid AND NOT a.attisdropped)::int AS columns
    FROM pg_namespace n WHERE n.nspname IN ${tx(ARCHIVES)} ORDER BY n.nspname`).map((r) => `${r.relations}/${r.columns}`).join(" ");

/** Whether the copy's two schemas hold anything yet. */
const isEmpty = async (db) => !(await db`
  SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ${db(BUILD_SCHEMAS)} LIMIT 1`).length;

/**
 * Drops what the last build left, a few relations to a transaction: dropping and
 * creating a whole schema in one asks the server for more locks than it has.
 * The marker goes first, so the Worker refuses the copy until a build finishes.
 */
async function empty(copy) {
  const step = (statement) => copy.begin(async (tx) => {
    const before = await archiveSize(tx);
    await tx.unsafe("SET LOCAL lock_timeout = '30s'");
    await tx.unsafe(statement);
    if ((await archiveSize(tx)) !== before) throw new Error("dropping the copy's schemas would change the earlier content; stopped");
  });
  await step("DROP TABLE IF EXISTS public.review_copy_marker");
  for (const [kinds, what] of [[["v"], "VIEW"], [["m"], "MATERIALIZED VIEW"], [["r", "p"], "TABLE"]]) {
    for (;;) {
      const names = await copy`SELECT format('%I.%I', n.nspname, c.relname) AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ${copy(BUILD_SCHEMAS)} AND c.relkind::text IN ${copy(kinds)} AND NOT c.relispartition LIMIT 40`;
      if (!names.length) break;
      await step(`DROP ${what} IF EXISTS ${names.map((r) => r.name).join(", ")} CASCADE`);
    }
  }
  await step("DROP SCHEMA IF EXISTS scm CASCADE; DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; CREATE SCHEMA scm");
}

/** The dump, `size` statements to a call of `run`. Its own session settings stay on the one connection. */
async function load(run, dump, members) {
  const statements = splitSqlStatements(cleanDump(dump, members));
  for (let i = 0; i < statements.length; i += 200) {
    const batch = statements.slice(i, i + 200);
    await run(async (tx) => {
      for (const statement of batch) await tx.unsafe(statement);
    });
  }
  say("schema loaded");
}

/** The rows the Worker's stand-in services show, when this checkout has them. */
async function standInSeed() {
  if (!existsSync(STAND_INS)) return [];
  const { build } = await import("esbuild");
  const out = await build({ entryPoints: [fileURLToPath(STAND_INS)], bundle: true, write: false, format: "esm", platform: "node", logLevel: "silent" });
  const module = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
  return module.STAND_IN_SEED;
}

/** Everything after the structure, in one transaction, the marker with it. */
async function fill(tx, source) {
  // pg_dump's preamble empties search_path and turns row_security off for the whole session.
  await tx.unsafe("SET LOCAL statement_timeout = 0");
  await tx.unsafe(`SET LOCAL row_security = on; SET LOCAL search_path = public, ${EXTENSION_SCHEMA}`);

  await tx`DELETE FROM public._pg_migrations`;
  for (let i = 0; i < source.migrations.length; i += 500) {
    await tx`INSERT INTO public._pg_migrations ${tx(source.migrations.slice(i, i + 500), "filename", "checksum")}`;
  }
  say(`migrations recorded: ${source.migrations.length}`);

  await tx.unsafe("CREATE TABLE public.review_copy_marker (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), archive_schema text NOT NULL)");
  await tx`INSERT INTO public.review_copy_marker (archive_schema) VALUES (${MARKER_ARCHIVE})`;

  await tx.unsafe(`
    GRANT USAGE ON SCHEMA public, scm TO service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA public, scm TO service_role;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public, scm TO service_role;
    GRANT ALL ON ALL ROUTINES IN SCHEMA public, scm TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public, scm GRANT ALL ON TABLES TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public, scm GRANT ALL ON SEQUENCES TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public, scm GRANT ALL ON ROUTINES TO service_role;
  `);

  const failed = await runSeed(tx, { reviewerEmail: EMAIL, passwordHash: HASH });
  for (const line of failed) console.error(`SEED ${clean(line)}`);
  if (failed.length) throw new Error(`${failed.length} part(s) of the seed did not fit the schema`);
  const standIns = await standInSeed();
  for (const { sql } of standIns) await tx.unsafe(sql);
  say(`seeded${standIns.length ? `, with ${standIns.length} statement(s) for the stand-ins` : ""}`);

  // After the seed and the grants: it looks the reviewer up and then holds that account still.
  if (existsSync(GUARD)) {
    const guard = readFileSync(GUARD, "utf8");
    if (endsTransaction(guard)) throw new Error("guard.sql may not begin or end a transaction");
    await tx`SELECT set_config('review.account_email', ${EMAIL}, true)`;
    await tx.unsafe(guard);
    await tx.unsafe(`SET LOCAL search_path = public, ${EXTENSION_SCHEMA}`);
    say("guard.sql installed");
  }

  // A matview may read another, so go round until none is left or none moves.
  let views = (await tx`SELECT format('%I.%I', schemaname, matviewname) AS name FROM pg_matviews WHERE schemaname IN ${tx(BUILD_SCHEMAS)}`).map((r) => r.name);
  const total = views.length;
  while (views.length) {
    const left = [];
    for (const name of views) {
      try { await tx.savepoint((sp) => sp.unsafe(`REFRESH MATERIALIZED VIEW ${name}`)); } catch { left.push(name); }
    }
    if (left.length === views.length) throw new Error(`could not refresh: ${left.join(", ")}`);
    views = left;
  }
  say(`materialized views refreshed: ${total}`);
  await tx.unsafe("NOTIFY pgrst, 'reload schema'");
}

/** What the database says now, as a list of what is wrong with it. */
async function verify(db, source) {
  const wrong = [];
  // A type is written with its schema only when the search_path does not hold it: read as readSource reads.
  await db`SELECT set_config('search_path', 'pg_catalog', true)`;
  const have = await shape(db, source.members);
  await db`SELECT set_config('search_path', ${`public, ${EXTENSION_SCHEMA}`}, true)`;
  const missing = [...source.shape].filter((line) => !have.has(line));
  if (missing.length) wrong.push(`${missing.length} object(s) of production's shape are missing, first: ${missing.slice(0, 5).join("; ")}`);
  const marks = await db`SELECT archive_schema FROM public.review_copy_marker`;
  if (marks.length !== 1 || marks[0].archive_schema !== MARKER_ARCHIVE) wrong.push("the marker is not exactly one row naming the archive");
  const [grants] = await db`SELECT has_schema_privilege('service_role', 'public', 'USAGE') AND has_schema_privilege('service_role', 'scm', 'USAGE')
      AND has_table_privilege('service_role', 'public.review_copy_marker', 'SELECT') AND has_table_privilege('service_role', 'public.users', 'SELECT') AS ok`;
  if (!grants.ok) wrong.push("service_role cannot read the copy");
  const [applied] = await db`SELECT count(*)::int AS n FROM public._pg_migrations`;
  if (applied.n !== source.migrations.length) wrong.push("the applied migrations are not the ones production lists");
  const [reviewer] = await db`SELECT count(*)::int AS n FROM public.users WHERE lower(email) = ${EMAIL} AND password_hash IS NOT NULL AND status = 'active'`;
  if (reviewer.n !== 1) wrong.push("the reviewer account is not there");
  const [unread] = await db`SELECT count(*)::int AS n FROM pg_matviews WHERE schemaname IN ${db(BUILD_SCHEMAS)} AND NOT ispopulated`;
  if (unread.n) wrong.push("a materialized view was not refreshed");
  const empty = await emptyScreens(db);
  if (empty.length) wrong.push(`${empty.length} phone screen(s) would be empty: ${empty.map((e) => e.split(":")[0]).join(", ")}`);
  return wrong;
}

function clean(text) {
  const secrets = [EMAIL, HASH];
  for (const dsn of [PRODUCTION, REVIEW]) {
    try {
      const u = new URL(dsn);
      secrets.push(dsn, u.hostname, decodeURIComponent(u.username).split(".")[1], u.password, decodeURIComponent(u.password));
    } catch { /* not an address: nothing of it to hide beyond the whole */ secrets.push(dsn); }
  }
  // The local address of a test run would blank ordinary words.
  return scrub(text, secrets.filter((s) => s && s.length > 7 && s !== "127.0.0.1" && s !== "localhost" && s !== "postgres"));
}

async function main() {
  if (!PRODUCTION || !REVIEW || !EMAIL.includes("@") || !HASH.includes("$")) {
    throw new Error("need PRODUCTION_DATABASE_URL, REVIEW_DATABASE_URL, STORE_REVIEW_COPY_EMAIL and REVIEW_PASSWORD_HASH");
  }
  const target = reviewTarget(REVIEW, PRODUCTION, deniedRefs(env("REVIEW_DENY_PROJECT_REFS")));
  if (!target.local && target.ref === null) throw new Error("the review address names no project");
  if (APPLY && env("CONFIRM") !== CONFIRM_PHRASE) throw new Error(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  say(`mode=${APPLY ? "APPLY" : "PLAN (rolled back)"}`);

  const dump = await dumpProduction();
  const source = await readSource();
  if (!source.shape.size || !source.migrations.length) throw new Error("production's schema or its migration list read as empty");
  if (endsTransaction(dump)) throw new Error("the dump may not begin or end a transaction");
  say(`production: ${source.shape.size} objects, ${source.migrations.length} applied migrations`);
  const needed = extensionsUsed(dump, source.members);
  say(`extensions the schema uses: ${needed.join(", ") || "none"}`);

  const copy = open(REVIEW);
  try {
    await copy.begin("read only", (tx) => preflight(tx, needed));
    if (APPLY) {
      await empty(copy);
      await load((work) => copy.begin(async (tx) => {
        // Said again in every transaction: a pooler need not keep the dump's own session settings.
        await tx.unsafe("SET LOCAL statement_timeout = 0; SET LOCAL check_function_bodies = false");
        await work(tx);
      }), dump, source.members);
      await copy.begin((tx) => fill(tx, source));
    } else if (await isEmpty(copy)) {
      await copy.begin(async (tx) => {
        await tx.unsafe("SET LOCAL statement_timeout = 0");
        await load((work) => work(tx), dump, source.members);
        await fill(tx, source);
        const wrong = await verify(tx, source);
        if (wrong.length) throw new Error(`the rehearsal's result is wrong: ${wrong.join(" | ")}`);
        throw ROLLBACK;
      });
    } else {
      say("plan finished: the copy already holds a build, which only MODE=apply replaces; the target and the dump checked out, nothing was rehearsed");
      return;
    }
  } catch (e) {
    if (e !== ROLLBACK) throw e;
    say("plan finished: the rehearsal checked out and was rolled back");
    return;
  } finally {
    await copy.end({ timeout: 5 });
  }
  if (!APPLY) return;

  const fresh = open(REVIEW);
  try {
    const wrong = await fresh.begin("read only", (tx) => verify(tx, source));
    if (wrong.length) throw new Error(`committed, but the read-back is wrong: ${wrong.join(" | ")}`);
    say("verified on a fresh connection: the shape, the reviewer, and rows behind the phone's lists (rehearse.mjs is what opens the screens)");
  } finally {
    await fresh.end({ timeout: 5 });
  }
}

main().catch((e) => {
  const where = [e.code, e.table_name, e.column_name, e.constraint_name].filter(Boolean).join(" ");
  // A server message can quote a value; what follows its colon stays out.
  const why = e.code ? String(e.message).replace(/:\s.*$/s, "") : String(e.message);
  console.error(clean(`FAILED ${where} ${why}`));
  process.exit(1);
});
