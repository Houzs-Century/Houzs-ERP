#!/usr/bin/env node
/* Staging proof for PR 6802: the Department P&L handler, before and after, against the STAGING database.
   A local PostgREST serves staging over loopback with every transaction rolled back; only GET and two
   read functions are let through. Prints read counts, byte sizes and yes/no, never a figure from a report.
   RE-RUN: inert. Nothing is written. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { Hono } from 'hono';
import postgres from 'postgres';

const STAGING = 'minnapsemfzjmtvnnvdd';
const PROD = 'anogrigyjbduyzclzjgn';
const DSN = process.env.DATABASE_URL ?? '';
if (!DSN.includes(STAGING) || DSN.includes(PROD)) { console.error('REFUSED: this connection is not the staging project'); process.exit(2); }
if ((process.env.MODE || 'plan') !== 'plan') { console.error('REFUSED: this proof only reads'); process.exit(2); }

const AFTER = 'dd1387c4ec56398e31920a5c8a85864329e22bdb';
const BEFORE = 'e07f5ba878bb681735c45955b1684695147d82c8';
const REST = 'http://127.0.0.1:3999';
const RPCS = new Set(['acc_gl_sums', 'acc_stock_value_as_of']);
const say = console.log.bind(console);

const checkout = (sha) => {
  const dir = `proof-${sha.slice(0, 9)}`;
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['fetch', '-q', '--depth=1', 'origin', sha]);
  execFileSync('bash', ['-c', `cd .. && git archive ${sha} backend/src | tar -x --strip-components=1 -C backend/${dir}`]);
  return `../${dir}/src`;
};

const uri = new URL(DSN);
uri.search = '';
execFileSync('docker', ['run', '-d', '--name', 'proof-rest', '-p', '127.0.0.1:3999:3000',
  '-e', 'PGRST_DB_URI', '-e', 'PGRST_DB_SCHEMAS=scm,public', '-e', 'PGRST_DB_ANON_ROLE=service_role', '-e', 'PGRST_DB_MAX_ROWS=1000',
  '-e', 'PGRST_DB_TX_END=rollback', '-e', 'PGRST_DB_PREPARED_STATEMENTS=false', '-e', 'PGRST_DB_CHANNEL_ENABLED=false', '-e', 'PGRST_DB_POOL=8',
  'postgrest/postgrest:v12.2.3'], { env: { ...process.env, PGRST_DB_URI: uri.toString() }, stdio: ['ignore', 'ignore', 'inherit'] });

const realFetch = globalThis.fetch;
let reads = [];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = (init.method ?? 'GET').toUpperCase();
  const path = url.pathname.replace('/rest/v1/', '/');
  const rpc = path.startsWith('/rpc/') ? path.slice(5) : null;
  if (url.origin !== REST || !(method === 'GET' || method === 'HEAD' || (method === 'POST' && rpc && RPCS.has(rpc)))) throw new Error(`blocked: ${method} ${path}`);
  const headers = new Headers(init.headers);
  headers.delete('authorization');
  headers.delete('apikey');
  const res = await realFetch(`${REST}${path}${url.search}`, { ...init, headers, signal: AbortSignal.timeout(45_000) });
  const body = await res.arrayBuffer();
  reads.push({ table: rpc ? `rpc/${rpc}` : path.slice(1), select: url.searchParams.get('select') ?? '', bytes: body.byteLength, ok: res.ok });
  return new Response(res.status === 204 ? null : body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json', 'content-range': res.headers.get('content-range') ?? '' } });
};

let up = false;
for (let i = 0; i < 60 && !up; i += 1) {
  up = await realFetch(`${REST}/accounts?select=account_code&limit=1`, { headers: { 'accept-profile': 'scm' } }).then((r) => r.ok, () => false);
  if (!up) await new Promise((r) => setTimeout(r, 2000));
}
if (!up) { console.error('PostgREST did not come up'); execFileSync('docker', ['rm', '-f', 'proof-rest']); process.exit(1); }

const sql = postgres(uri.toString(), { ssl: 'require', prepare: false, max: 1, fetch_types: false, connection: { default_transaction_read_only: 'on' },
  types: { bigint: { to: 20, from: [20], parse: Number, serialize: String } } });
const { d1Compat } = await import('../src/db/d1-compat');
const env = { SUPABASE_URL: REST, SUPABASE_SERVICE_ROLE_KEY: 'local-no-key', DB: d1Compat(() => sql) };

const load = async (label, src) => {
  const { departmentViewHandler } = await import(`${src}/scm/routes/acc-departments`);
  const { getSupabaseService } = await import(`${src}/db/supabase`);
  return { label, open: async (company, path) => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set('supabase', getSupabaseService(env, null));
      c.set('companyId', company);
      c.set('allowedCompanyIds', [company]);
      c.set('houzsUser', { id: 0, name: 'staging proof', permissions_set: ['scm.payment_voucher.post'] });
      await next();
    });
    app.get('/dept', departmentViewHandler);
    reads = [];
    const muted = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = () => {};
    try {
      const res = await app.request(path, {}, env);
      const text = await res.text();
      let error = null;
      if (res.status !== 200) { try { error = JSON.parse(text).error ?? 'unknown'; } catch { error = 'not json'; } }
      return { status: res.status, error, hash: createHash('sha256').update(text).digest('hex'), replyBytes: text.length, reads };
    } finally { Object.assign(console, muted); }
  } };
};
const versions = [await load('before', checkout(BEFORE)), await load('6802', checkout(AFTER)), await load('main', '../src')];

const { rows: months } = { rows: await sql.unsafe(`SELECT company_id, to_char(max(entry_date), 'YYYY-MM') AS last FROM scm.v_gl_entries WHERE entry_date <= now() GROUP BY 1 ORDER BY 1`) };
say(`last ledger month per company: ${months.map((m) => `${m.company_id}=${m.last}`).join(', ')}`);
const lastOf = (company) => months.find((m) => Number(m.company_id) === company)?.last;
const back = (ym, n) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7); };
const endOf = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

const cases = [
  [2, 'ga', 'actual', 3], [1, 'exhibition', 'actual', 3], [1, 'exhibition', 'performance', 1],
];
const sum = (rows) => rows.reduce((a, r) => a + r.bytes, 0);
setTimeout(() => { console.error("gave up after 8 minutes"); process.exit(1); }, 480_000).unref();
for (const [company, d, basis, n] of cases) {
  const last = lastOf(company);
  if (!last) { say(`company ${company}: no ledger on staging`); continue; }
  const path = `/dept?d=${d}&dbasis=${basis}&from=${back(last, n - 1)}-01&to=${endOf(last)}`;
  say(`\n== company ${company} ${d} ${basis} ${n} month(s)`);
  const hashes = [];
  for (const v of versions) {
    const r = await v.open(company, path);
    if (r.status !== 200) { say(`${v.label}: HTTP ${r.status} ${r.error}`); continue; }
    hashes.push(r.hash);
    say(`${v.label}: total ${r.reads.length} reads ${sum(r.reads)} bytes, failed reads ${r.reads.filter((x) => !x.ok).length}, reply ${r.replyBytes} bytes`);
    const by = Map.groupBy(r.reads, (x) => x.table);
    say(`  ${[...by].sort((a, b) => sum(b[1]) - sum(a[1])).map(([t, rows]) => `${t} ${rows.length}/${sum(rows)}`).join('; ')}`);
    const shapes = Map.groupBy(r.reads.filter((x) => x.table === 'accounts'), (x) => x.select);
    for (const [select, rows] of shapes) say(`  accounts select ${select}: ${rows.length} read(s), ${sum(rows)} bytes`);
  }
  say(`same reply in ${hashes.length} versions: ${new Set(hashes).size === 1 ? 'yes' : 'NO'}`);
}
await sql.end();
execFileSync('docker', ['rm', '-f', 'proof-rest'], { stdio: 'ignore' });
process.exit(0);
