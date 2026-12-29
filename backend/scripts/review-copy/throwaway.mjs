// A throwaway local database shaped like the review copy: its plain login, the
// archived schema shut to it, extensions in their own schema, and the roles the
// REST server takes. For rehearsals and tests only; refuses a hosted address.
// No shebang: a test imports it.
import postgres from "postgres";
import { newPassword, scramVerifier } from "../lib/review-copy-target.mjs";
import { addressOf, EXTENSION_SCHEMA } from "../lib/review-copy-dump.mjs";

export const ARCHIVE = "archive_houzs_20260612";

export const open = (dsn, extra = {}) => postgres(dsn, { max: 1, prepare: false, onnotice: () => {}, ...extra });

export function withDatabase(adminUrl, database, user, password) {
  const u = new URL(adminUrl);
  u.pathname = `/${database}`;
  if (user) {
    u.username = user;
    u.password = password;
  }
  return u.toString();
}

function localOnly(adminUrl) {
  if (!addressOf(adminUrl).local) throw new Error("a throwaway database may only be on this machine");
}

/** Creates `database` afresh. @returns its address as review_app, and as the administrator. */
export async function throwawayTarget(adminUrl, database, extensions = ["pg_trgm"]) {
  localOnly(adminUrl);
  const password = newPassword();
  const admin = open(adminUrl);
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    for (const role of ["anon", "authenticated", "service_role", "authenticator"]) {
      await admin.unsafe(`DO $$ BEGIN CREATE ROLE ${role}; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    }
    // The hosted service role passes row security; so must this one.
    await admin.unsafe("ALTER ROLE service_role BYPASSRLS");
    await admin.unsafe("DO $$ BEGIN CREATE ROLE review_app LOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$");
    await admin.unsafe(`ALTER ROLE review_app LOGIN PASSWORD '${scramVerifier(password)}'`);
    await admin.unsafe(`CREATE DATABASE ${database}`);
    await admin.unsafe(`GRANT CREATE ON DATABASE ${database} TO review_app`);
  } finally {
    await admin.end();
  }
  const own = withDatabase(adminUrl, database);
  const target = open(own);
  try {
    await target.unsafe(`CREATE SCHEMA ${EXTENSION_SCHEMA}`);
    for (const name of extensions) await target.unsafe(`CREATE EXTENSION IF NOT EXISTS "${name.replace(/"/g, "")}" SCHEMA ${EXTENSION_SCHEMA}`);
    await target.unsafe(`GRANT USAGE ON SCHEMA ${EXTENSION_SCHEMA} TO review_app, service_role;
      CREATE SCHEMA ${ARCHIVE}; CREATE TABLE ${ARCHIVE}.kept (a int);
      DROP SCHEMA public CASCADE; CREATE SCHEMA public AUTHORIZATION review_app; CREATE SCHEMA scm AUTHORIZATION review_app;
      GRANT USAGE ON SCHEMA public, scm TO service_role`);
  } finally {
    await target.end();
  }
  return { reviewUrl: withDatabase(adminUrl, database, "review_app", password), adminUrl: own };
}

export async function dropThrowaway(adminUrl, databases) {
  localOnly(adminUrl);
  const admin = open(adminUrl);
  try {
    for (const database of databases) await admin.unsafe(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
}
