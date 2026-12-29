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

/** The project's service key out of the CLI's JSON; never one of another project. */
export function serviceKeyFor(json, ref) {
  const rows = JSON.parse(json);
  const keys = Array.isArray(rows) ? rows : (rows.keys ?? []);
  const key = keys.find((k) => k.name === 'service_role')?.api_key;
  if (!key) throw new Error('the CLI did not list a service_role key');
  let claims;
  try {
    claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    throw new Error('the service key is not in a form whose project can be checked');
  }
  if (claims.ref !== ref || claims.role !== 'service_role') throw new Error('the key listed is not the service key of this project');
  return key;
}

/** Another program's words, with addresses and the given values taken out. */
export function scrub(text, secrets = []) {
  let out = String(text).replace(/postgres(ql)?:\/\/\S+/g, '<address>').replace(/SCRAM-SHA-256\$[^\s'"]+/g, '<verifier>');
  for (const s of secrets) if (s) out = out.split(s).join('<hidden>');
  return out;
}
