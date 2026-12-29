/* The rehearsal before a rebuild: builds the copy on a throwaway database of this
 * machine from production's structure, starts the app over it, signs in as a
 * reviewer and opens every phone menu screen. The workflow runs it before the
 * step that drops anything, so a build whose screens do not open changes nothing.
 * By hand, from backend/:
 *   node scripts/review-copy/rehearse.mjs
 *
 * Needs  PRODUCTION_DATABASE_URL  read only: what build.mjs reads
 *        REHEARSAL_DATABASE_URL   an administrator of a throwaway Postgres on
 *                                 this machine; a hosted address is refused
 *        POSTGREST_BIN or POSTGREST_IMAGE, and PG_DUMP, as build.mjs and
 *        run-app.mjs take them
 *
 * RE-RUN: each run drops its own throwaway database, builds it again and drops it
 * at the end. It writes nowhere else.
 *
 * The log of this repository's workflows is public: the sign-in it makes up is
 * never printed. */
import "../lib/public-log-guard.mjs";
import { spawn } from "node:child_process";
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { pgSslMode } from "../lib/pg-ssl-mode.mjs";
import { startApp } from "./run-app.mjs";
import { checkScreens } from "./screens.mjs";
import { dropThrowaway, open, throwawayTarget } from "./throwaway.mjs";

const env = (name) => String(process.env[name] ?? "").trim();
const DATABASE = "review_rehearsal";
const EMAIL = "reviewer@example.invalid";

async function extensionsOfProduction(url, admin) {
  const read = async (dsn, query) => {
    const db = open(dsn, { ssl: pgSslMode(dsn) });
    try {
      return (await db.unsafe(query)).map((r) => r.name);
    } finally {
      await db.end({ timeout: 5 });
    }
  };
  const used = await read(url, "SELECT e.extname AS name FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE n.nspname IN ('public', 'scm', 'extensions')");
  const here = new Set(await read(admin, "SELECT name FROM pg_available_extensions"));
  return used.filter((name) => here.has(name));
}

/** As services/auth.ts stores a password. */
function storedForm(password) {
  const salt = randomBytes(16);
  return `${salt.toString("base64")}$${pbkdf2Sync(password, salt, 100000, 32, "sha256").toString("base64")}`;
}

const build = (extra) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./build.mjs", import.meta.url))], { env: { ...process.env, ...extra }, stdio: "inherit" });
  child.on("error", reject);
  child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("the build on the throwaway database failed"))));
});

async function main() {
  const production = env("PRODUCTION_DATABASE_URL");
  const admin = env("REHEARSAL_DATABASE_URL");
  if (!production || !admin) throw new Error("need PRODUCTION_DATABASE_URL and REHEARSAL_DATABASE_URL");
  const target = await throwawayTarget(admin, DATABASE, await extensionsOfProduction(production, admin));
  let app = null;
  try {
    const password = randomBytes(18).toString("base64url");
    await build({
      REVIEW_DATABASE_URL: target.reviewUrl, STORE_REVIEW_COPY_EMAIL: EMAIL, REVIEW_PASSWORD_HASH: storedForm(password),
      MODE: "apply", CONFIRM: "REBUILD THE REVIEW COPY",
    });
    app = await startApp({ restDatabaseUrl: target.adminUrl, appDatabaseUrl: target.reviewUrl });
    const result = await checkScreens({ base: app.url, email: EMAIL, password });
    for (const line of result.failures) console.error(`SCREEN ${line}`);
    if (result.failures.length) throw new Error(`${result.failures.length} screen check(s) failed`);
    console.log(`rehearsal passed: ${result.calls} list calls, ${result.opened} records opened, ${result.creates} forms saved, one approval and one rejection in each company`);
  } finally {
    if (app) await app.stop();
    await dropThrowaway(admin, [DATABASE]);
  }
}

main().catch((e) => {
  console.error(`FAILED ${String(e.message).split("\n")[0]}`);
  process.exit(1);
});
