// The pure half of backend/scripts/review-copy-setup.mjs: which database it may
// touch, and the values it makes. No shebang: a test imports it.
import { createHash, createHmac, pbkdf2Sync, randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';

/* Where the repo already names the production and staging projects. */
const KNOWN_REFS = [
  { file: 'staging-clear-preview-migration-rows.mjs', name: 'PROD_REF' },
  { file: 'pg-migrate.mjs', name: 'STAGING_PROJECT_REF' },
  { file: 'staging-clear-preview-migration-rows.mjs', name: 'STAGING_REF' },
];
const REF = /^[a-z]{20}$/;

/** Project refs this tool never touches. Throws rather than return a short list. */
export function deniedRefs(extra = '', read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')) {
  const refs = new Set();
  for (const { file, name } of KNOWN_REFS) {
    const found = new RegExp(`\\b${name}\\s*=\\s*["']([a-z]{20})["']`).exec(read(file))?.[1];
    if (!found) throw new Error(`cannot read ${name} from backend/scripts/${file}; refusing to run without the deny list`);
    refs.add(found);
  }
  for (const ref of String(extra).split(/[\s,]+/).filter(Boolean)) refs.add(ref.toLowerCase());
  return [...refs];
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The admin address, accepted only when it names the project the operator named
 * and no denied one. `ref` 'local' means a throwaway cluster on this machine.
 * No message here repeats any part of the address.
 */
export function adminTarget(dsn, ref, denied) {
  if (!ref) throw new Error('set REVIEW_PROJECT_REF to the project this run is for');
  if (ref !== 'local' && !REF.test(ref)) throw new Error('REVIEW_PROJECT_REF is not a project ref');
  if (denied.includes(ref)) throw new Error('REVIEW_PROJECT_REF is a production or staging project; refusing');
  let url;
  try {
    url = new URL(dsn);
  } catch {
    throw new Error('the admin database address is not a usable postgres:// address');
  }
  if (!/^postgres(ql)?:$/.test(url.protocol)) throw new Error('the admin database address is not a postgres:// address');
  const everything = decodeURIComponent(dsn).toLowerCase();
  if (denied.some((d) => everything.includes(d))) throw new Error('the admin database address names a production or staging project; refusing');
  if ([...url.searchParams.keys()].some((k) => k !== 'sslmode')) throw new Error('the admin database address may carry no option but sslmode');
  const host = url.hostname.toLowerCase();
  const user = decodeURIComponent(url.username);
  const base = { host, port: url.port || '5432', database: url.pathname.slice(1) || 'postgres' };
  if (ref === 'local') {
    if (!LOOPBACK.has(host)) throw new Error('REVIEW_PROJECT_REF=local is for a database on this machine only');
    return { ...base, ref, pooler: false, local: true };
  }
  if (host === `db.${ref}.supabase.co`) return { ...base, ref, pooler: false, local: false };
  if (host.endsWith('.pooler.supabase.com') && user.endsWith(`.${ref}`)) return { ...base, ref, pooler: true, local: false };
  throw new Error('the admin database address does not belong to the project in REVIEW_PROJECT_REF');
}

/* Supabase is reached over its Management API and nothing else: no CLI, which on
   some networks asks the project for a writing database login and clears its
   network bans before it sends a query. */
export const SUPABASE_API = 'https://api.supabase.com';

/** The project named by the operator, when there is no admin address to check it against. */
export function namedTarget(ref, denied) {
  if (!ref) throw new Error('set REVIEW_PROJECT_REF to the project this run is for');
  if (!REF.test(ref)) throw new Error('REVIEW_PROJECT_REF is not a project ref');
  if (denied.includes(ref)) throw new Error('REVIEW_PROJECT_REF is a production or staging project; refusing');
  return { ref, database: 'postgres', pooler: true, local: false };
}

/**
 * One request, the answer's text back. An error whose words carry the database's
 * own "ERROR:" is marked `refused`: that transaction is known to have rolled
 * back. Any other failure says nothing about what the database did.
 */
export async function supabaseApi(token, path, body, send = fetch) {
  if (!token) throw new Error('set SUPABASE_ACCESS_TOKEN to a Supabase personal access token (dashboard, Account, Access Tokens)');
  const what = `Supabase API ${path.split('?')[0]}`;
  let status;
  let text;
  try {
    const res = await send(`${SUPABASE_API}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(300_000),
    });
    status = res.status;
    text = await res.text();
  } catch (err) {
    throw new Error(`${what} got no answer (${err.cause?.code ?? err.name})`);
  }
  if (status >= 200 && status < 300) return text;
  if (status === 401 || status === 403) throw new Error(`${what} refused SUPABASE_ACCESS_TOKEN (status ${status})`);
  let said = text;
  try { said = JSON.parse(text).message ?? text; } catch { /* not JSON: the text itself */ }
  const error = new Error(`${what} answered ${status}: ${String(said).slice(0, 600)}`);
  error.refused = /\bERROR:/.test(String(said));
  throw error;
}

function parsed(out, what) {
  try {
    return JSON.parse(out);
  } catch {
    throw new Error(`Supabase did not answer ${what} in JSON`);
  }
}

/** The named project's own entry in the token's list. */
export function listedProject(out, ref) {
  const answer = parsed(out, 'the project list');
  const found = (Array.isArray(answer) ? answer : []).find((p) => (p.ref ?? p.id) === ref);
  if (!found) throw new Error('the Supabase account of this token does not list the project in REVIEW_PROJECT_REF; refusing');
  return { ref, name: String(found.name ?? '(no name)') };
}

export function queryRows(out) {
  const rows = parsed(out, 'the query');
  if (!Array.isArray(rows)) throw new Error('Supabase did not answer the query with rows');
  return rows;
}

/** The host of this project's own session pooler, out of its pooler settings. */
export function projectPoolerHost(out, ref) {
  const answer = parsed(out, 'the pooler settings');
  const primary = (Array.isArray(answer) ? answer : [answer]).find((p) => p?.database_type === 'PRIMARY');
  if (!primary || !String(primary.db_user).endsWith(`.${ref}`) || !primary.db_host) {
    throw new Error('Supabase did not give this project\'s pooler host; set REVIEW_POOLER_HOST');
  }
  return String(primary.db_host);
}

/** The top-level account_id of a wrangler.toml. */
export function accountIdFrom(toml) {
  const top = String(toml).split(/^\s*\[/m)[0];
  const id = /^account_id\s*=\s*"([0-9a-f]{32})"/m.exec(top)?.[1];
  if (!id) throw new Error('cannot read account_id from backend/wrangler.toml; stopping rather than let wrangler choose an account');
  return id;
}

/**
 * Where the copy's own login connects. A Supabase session pooler host, or (tests
 * only) "127.0.0.1:port/database" for a throwaway cluster on this machine.
 */
export function poolerAddress(value) {
  const text = String(value).trim().toLowerCase();
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.pooler\.supabase\.com$/.test(text)) return { host: text, port: '5432', database: 'postgres', local: false };
  const local = /^(127\.0\.0\.1|localhost):(\d{1,5})\/([a-z0-9_]+)$/.exec(text);
  if (local) return { host: local[1], port: local[2], database: local[3], local: true };
  throw new Error('the pooler host is not a Supabase session pooler host name (as in aws-0-region.pooler.supabase.com)');
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
export const newPassword = (length = 32) => Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
export const newKey = () => randomBytes(32).toString('base64');

/** The verifier Postgres stores, so the password itself is never sent to it. */
export function scramVerifier(password, salt = randomBytes(16), rounds = 4096) {
  const salted = pbkdf2Sync(password, salt, rounds, 32, 'sha256');
  const hmac = (key, text) => createHmac('sha256', key).update(text).digest();
  const stored = createHash('sha256').update(hmac(salted, 'Client Key')).digest('base64');
  return `SCRAM-SHA-256$${rounds}:${salt.toString('base64')}$${stored}:${hmac(salted, 'Server Key').toString('base64')}`;
}

/** The app's own stored form (backend/src/services/auth.ts hashPassword). */
export function appPasswordHash(password, salt = randomBytes(16)) {
  return `${salt.toString('base64')}$${pbkdf2Sync(password, salt, 100_000, 32, 'sha256').toString('base64')}`;
}

/**
 * The project's service key out of its key list; never one of another project.
 * An older key is a token that names its project. A newer one (sb_secret_...)
 * names nothing, so it is accepted only when the project's own REST address
 * takes it and refuses a made-up one.
 */
export async function serviceKeyFor(json, ref, send = fetch) {
  const rows = JSON.parse(json);
  const keys = Array.isArray(rows) ? rows : (rows.keys ?? []);
  const older = keys.find((k) => k.name === 'service_role')?.api_key;
  if (older) {
    let claims;
    try {
      claims = JSON.parse(Buffer.from(older.split('.')[1], 'base64url').toString('utf8'));
    } catch {
      throw new Error('the service_role key listed is not in a form whose project can be checked; nothing was stored');
    }
    if (claims.ref !== ref || claims.role !== 'service_role') throw new Error('the key listed is not the service key of this project');
    return older;
  }
  const newer = keys.map((k) => String(k.api_key ?? '')).find((k) => k.startsWith('sb_secret_'));
  if (!newer) throw new Error('Supabase did not list a service_role key or a secret key');
  if (!/^sb_secret_[A-Za-z0-9_-]{16,}$/.test(newer)) {
    throw new Error('Supabase listed the secret key only in masked form, so it cannot be used; nothing was stored');
  }
  const status = async (key) => {
    const res = await send(`https://${ref}.supabase.co/rest/v1/`, {
      headers: { apikey: key, authorization: `Bearer ${key}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    return res.status;
  };
  let answers;
  try {
    answers = [await status(newer), await status(`sb_secret_${newKey().replace(/[^A-Za-z0-9]/g, '')}`)];
  } catch {
    answers = [0, 0];
  }
  if (answers[0] !== 200 || answers[1] !== 401) {
    throw new Error(`cannot prove the secret key belongs to this project (its REST address answered ${answers[0]} to it and ${answers[1]} to a made-up key); nothing was stored`);
  }
  return newer;
}

/** Another program's words, with addresses and the given values taken out. */
export function scrub(text, secrets = []) {
  let out = String(text).replace(/postgres(ql)?:\/\/\S+/g, '<address>').replace(/SCRAM-SHA-256\$[^\s'"]+/g, '<verifier>');
  for (const s of secrets) if (s) out = out.split(s).join('<hidden>');
  return out;
}
