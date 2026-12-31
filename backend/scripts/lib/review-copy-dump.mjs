// The pure half of backend/scripts/review-copy/build.mjs: which database it may
// load, and how a dump of production's schema is made to fit there.
// No shebang: a test imports it.

const LOOPBACK = new Set(["localhost", "127.0.0.1"]);
export const BUILD_SCHEMAS = ["public", "scm"];
/** Where extensions live in the copy: a schema its login does not own. */
export const EXTENSION_SCHEMA = "extensions";

/** The parts of a postgres address that say which database it is. */
export function addressOf(dsn) {
  let url;
  try {
    url = new URL(dsn);
  } catch {
    throw new Error("a database address is not a usable postgres:// address");
  }
  if (!/^postgres(ql)?:$/.test(url.protocol)) throw new Error("a database address is not a postgres:// address");
  const host = url.hostname.toLowerCase();
  const user = decodeURIComponent(url.username);
  const direct = /^db\.([a-z]{20})\.supabase\.co$/.exec(host)?.[1];
  const pooled = host.endsWith(".pooler.supabase.com") ? /\.([a-z]{20})$/.exec(user)?.[1] : undefined;
  return {
    host, user, login: pooled ? user.slice(0, user.lastIndexOf(".")) : user, ref: direct ?? pooled ?? null,
    port: url.port || "5432", database: url.pathname.slice(1) || "postgres", local: LOOPBACK.has(host),
  };
}

/**
 * The target, accepted only as the copy's own login on a project that is
 * neither on the deny list (production, staging) nor the one being dumped.
 * No message here repeats any part of an address.
 */
export function reviewTarget(reviewDsn, productionDsn, denied) {
  const to = addressOf(reviewDsn);
  const from = addressOf(productionDsn);
  const everything = decodeURIComponent(reviewDsn).toLowerCase();
  if (denied.some((ref) => everything.includes(ref))) throw new Error("the review address names a production or staging project; refusing");
  if (to.login !== "review_app") throw new Error("the review address must sign in as review_app");
  if ([...new URL(reviewDsn).searchParams.keys()].some((k) => k !== "sslmode")) throw new Error("the review address may carry no option but sslmode");
  if (!to.local && !to.ref) throw new Error("the review address is neither a project's own host nor its pooler");
  if (to.ref && to.ref === from.ref) throw new Error("the review address is the project being dumped; refusing");
  if (to.host === from.host && to.port === from.port && to.database === from.database && to.ref === from.ref) {
    throw new Error("the review address is the database being dumped; refusing");
  }
  return to;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Which of the source's extensions the dump leans on. `members` is {extension, name} rows. */
export function extensionsUsed(dump, members) {
  const used = new Set();
  for (const { extension, name } of members) {
    if (used.has(extension)) continue;
    if (new RegExp(`\\b(?:public|scm|${EXTENSION_SCHEMA})\\."?${esc(name)}"?(?![A-Za-z0-9_])`).test(dump)) used.add(extension);
  }
  return [...used].sort();
}

/** The roles every Supabase project has, so the copy has them too. */
const PLATFORM_ROLES = new Set(["public", "anon", "authenticated", "service_role", "authenticator"]);

/**
 * Leaves out the policies that let only another application's login read a table.
 * The copy has no such login, and without the policy nobody gains anything.
 */
const withoutOtherLogins = (dump) =>
  dump.replace(/^CREATE POLICY [^;]*? TO ([\w", ]+?)(?: USING\b| WITH CHECK\b|;)[\s\S]*?(?:(?<=;)|;)$/gm, (statement, roles) =>
    roles.split(",").some((r) => PLATFORM_ROLES.has(r.trim().replace(/"/g, "").toLowerCase())) ? statement : "");

/**
 * The dump as the copy can take it: no psql commands, no schema creation (the
 * build makes its own two), extension objects looked for where the copy keeps
 * them, and functions that pin a search_path able to see that schema.
 */
export function cleanDump(dump, members) {
  let out = withoutOtherLogins(dump)
    .replace(/^\\.*$/gm, "")
    .replace(/^SET transaction_timeout = .*$/gm, "")
    .replace(/^CREATE SCHEMA (?:public|scm);$/gm, "");
  const names = [...new Set(members.map((m) => m.name))].sort((a, b) => b.length - a.length).map(esc);
  if (names.length) {
    out = out.replace(new RegExp(`\\b(?:public|scm)\\.("?(?:${names.join("|")})"?)(?![A-Za-z0-9_])`, "g"), `${EXTENSION_SCHEMA}.$1`);
    out = out.replace(/OPERATOR\((?:public|scm)\./g, `OPERATOR(${EXTENSION_SCHEMA}.`);
  }
  return out.replace(/^(\s+SET search_path TO .*?)$/gm, (line) =>
    line.includes(EXTENSION_SCHEMA) ? line : `${line}, '${EXTENSION_SCHEMA}'`);
}

/** guard.sql and the dump run inside the build's one transaction, so neither may end it. */
export function endsTransaction(sql) {
  return /^\s*(?:BEGIN|COMMIT|ROLLBACK|END)\s*(?:TRANSACTION|WORK)?\s*;/im.test(sql.replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, "''"));
}
